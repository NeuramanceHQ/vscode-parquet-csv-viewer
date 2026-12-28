'use strict';

const zlib = require('node:zlib');

const PARQUET_TYPES = {
  0: 'BOOLEAN',
  1: 'INT32',
  2: 'INT64',
  3: 'INT96',
  4: 'FLOAT',
  5: 'DOUBLE',
  6: 'BYTE_ARRAY',
  7: 'FIXED_LEN_BYTE_ARRAY',
};

const CODECS = {
  0: 'UNCOMPRESSED',
  1: 'SNAPPY',
  2: 'GZIP',
  3: 'LZO',
  4: 'BROTLI',
  5: 'LZ4',
  6: 'ZSTD',
  7: 'LZ4_RAW',
};

const ENCODINGS = {
  0: 'PLAIN',
  2: 'PLAIN_DICTIONARY',
  3: 'RLE',
  4: 'BIT_PACKED',
  5: 'DELTA_BINARY_PACKED',
  6: 'DELTA_LENGTH_BYTE_ARRAY',
  7: 'DELTA_BYTE_ARRAY',
  8: 'RLE_DICTIONARY',
};

const PAGE_TYPES = {
  0: 'DATA_PAGE',
  1: 'INDEX_PAGE',
  2: 'DICTIONARY_PAGE',
  3: 'DATA_PAGE_V2',
};

class ThriftCompactReader {
  constructor(buf, offset = 0) {
    this.buf = buf;
    this.pos = offset;
  }

  readByte() {
    if (this.pos >= this.buf.length) {
      throw new Error('Unexpected EOF reading Thrift compact stream');
    }
    const b = this.buf[this.pos];
    this.pos += 1;
    return b;
  }

  readVarintBig() {
    let shift = 0n;
    let result = 0n;
    while (true) {
      const b = this.readByte();
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) {
        return result;
      }
      shift += 7n;
      if (shift > 70n) {
        throw new Error('Thrift varint overflow');
      }
    }
  }

  readVarint() {
    return Number(this.readVarintBig());
  }

  readZigZagBig() {
    const u = this.readVarintBig();
    return (u >> 1n) ^ -(u & 1n);
  }

  readZigZag() {
    return Number(this.readZigZagBig());
  }

  readBinary() {
    const len = this.readVarint();
    if (this.pos + len > this.buf.length) {
      throw new Error('Thrift binary length exceeds buffer');
    }
    const slice = this.buf.subarray(this.pos, this.pos + len);
    this.pos += len;
    return slice;
  }

  readString() {
    return this.readBinary().toString('utf-8');
  }

  readStruct() {
    const obj = {};
    let lastFieldId = 0;
    while (this.pos < this.buf.length) {
      const header = this.readByte();
      if (header === 0) {
        break;
      }
      const delta = (header >> 4) & 0x0f;
      const type = header & 0x0f;
      const fieldId = delta === 0 ? this.readZigZag() : lastFieldId + delta;
      lastFieldId = fieldId;
      obj[fieldId] = this.readValue(type);
    }
    return obj;
  }

  readValue(type) {
    if (type === 1) return true;
    if (type === 2) return false;
    if (type === 3) return this.readByte();
    if (type === 4 || type === 5) return this.readZigZag();
    if (type === 6) return Number(this.readZigZagBig());
    if (type === 7) {
      const val = this.buf.readDoubleLE(this.pos);
      this.pos += 8;
      return val;
    }
    if (type === 8) return this.readBinary();
    if (type === 9 || type === 10) {
      const hdr = this.readByte();
      let size = (hdr >> 4) & 0x0f;
      const elemType = hdr & 0x0f;
      if (size === 15) {
        size = this.readVarint();
      }
      const arr = [];
      for (let i = 0; i < size; i += 1) {
        arr.push(this.readValue(elemType));
      }
      return arr;
    }
    if (type === 11) {
      const size = this.readVarint();
      const map = [];
      if (size > 0) {
        const kv = this.readByte();
        const kt = (kv >> 4) & 0x0f;
        const vt = kv & 0x0f;
        for (let i = 0; i < size; i += 1) {
          map.push([this.readValue(kt), this.readValue(vt)]);
        }
      }
      return map;
    }
    if (type === 12) return this.readStruct();
    throw new Error(`Unsupported Thrift compact type: ${type}`);
  }
}

function decodePlainValues(buf, offset, count, physType, typeLength = 0) {
  const values = [];
  let pos = offset;
  if (physType === 'BOOLEAN') {
    for (let i = 0; i < count; i += 1) {
      const byteIdx = pos + (i >> 3);
      if (byteIdx >= buf.length) break;
      values.push(((buf[byteIdx] >> (i & 7)) & 1) === 1 ? 'true' : 'false');
    }
    return values;
  }
  for (let i = 0; i < count; i += 1) {
    if (physType === 'INT32') {
      if (pos + 4 > buf.length) break;
      values.push(String(buf.readInt32LE(pos)));
      pos += 4;
    } else if (physType === 'INT64') {
      if (pos + 8 > buf.length) break;
      values.push(String(buf.readBigInt64LE(pos)));
      pos += 8;
    } else if (physType === 'FLOAT') {
      if (pos + 4 > buf.length) break;
      values.push(String(Number(buf.readFloatLE(pos).toPrecision(7))));
      pos += 4;
    } else if (physType === 'DOUBLE') {
      if (pos + 8 > buf.length) break;
      values.push(String(buf.readDoubleLE(pos)));
      pos += 8;
    } else if (physType === 'BYTE_ARRAY') {
      if (pos + 4 > buf.length) break;
      const len = buf.readInt32LE(pos);
      pos += 4;
      if (len < 0 || pos + len > buf.length) break;
      values.push(buf.subarray(pos, pos + len).toString('utf-8'));
      pos += len;
    } else if (physType === 'FIXED_LEN_BYTE_ARRAY') {
      const sz = typeLength || 0;
      if (sz <= 0 || pos + sz > buf.length) break;
      values.push(buf.subarray(pos, pos + sz).toString('hex'));
      pos += sz;
    } else {
      break;
    }
  }
  return values;
}

function decodeRleHybrid(buf, offset, bitWidth, count) {
  const out = [];
  let pos = offset;
  if (bitWidth === 0) {
    for (let i = 0; i < count; i += 1) out.push(0);
    return { values: out, nextPos: pos };
  }
  const mask = (1 << bitWidth) - 1;
  while (out.length < count && pos < buf.length) {
    let header = 0;
    let shift = 0;
    while (pos < buf.length) {
      const b = buf[pos++];
      header |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    if ((header & 1) === 0) {
      const runLen = header >>> 1;
      const widthBytes = Math.ceil(bitWidth / 8);
      let val = 0;
      for (let i = 0; i < widthBytes && pos < buf.length; i += 1) {
        val |= buf[pos++] << (i * 8);
      }
      for (let i = 0; i < runLen && out.length < count; i += 1) {
        out.push(val);
      }
    } else {
      const numGroups = header >>> 1;
      const totalVals = numGroups * 8;
      let bitBuf = 0;
      let bitsInBuf = 0;
      for (let i = 0; i < totalVals; i += 1) {
        while (bitsInBuf < bitWidth && pos < buf.length) {
          bitBuf |= buf[pos++] << bitsInBuf;
          bitsInBuf += 8;
        }
        const v = bitBuf & mask;
        bitBuf >>>= bitWidth;
        bitsInBuf -= bitWidth;
        if (out.length < count) {
          out.push(v);
        }
      }
    }
  }
  return { values: out, nextPos: pos };
}

function decompressPage(raw, codec) {
  if (codec === 'UNCOMPRESSED') return raw;
  if (codec === 'GZIP') return zlib.gunzipSync(raw);
  return null;
}

function readColumnChunkValues(buf, colMeta, schemaElem, maxValues) {
  const codec = CODECS[colMeta[4]] || `CODEC_${colMeta[4]}`;
  const physType = PARQUET_TYPES[colMeta[1]] || schemaElem.type;
  const dataOffset = colMeta[9] || 0;
  const dictOffset = colMeta[11];
  const totalCompSize = colMeta[7] || 0;
  const startPos = dictOffset !== undefined && dictOffset > 0 && dictOffset < dataOffset ? dictOffset : dataOffset;
  const endPos = Math.min(buf.length, startPos + totalCompSize);
  const optional = schemaElem.repetitionType === 1;

  let dictionary = null;
  const values = [];
  let pos = startPos;

  while (pos < endPos && values.length < maxValues) {
    const reader = new ThriftCompactReader(buf, pos);
    let pageHeader;
    try {
      pageHeader = reader.readStruct();
    } catch {
      break;
    }
    const pageType = PAGE_TYPES[pageHeader[1]] || 'UNKNOWN';
    const compSize = pageHeader[3] || 0;
    const bodyStart = reader.pos;
    if (bodyStart + compSize > buf.length) {
      break;
    }
    const compressed = buf.subarray(bodyStart, bodyStart + compSize);
    pos = bodyStart + compSize;

    const uncompressed = decompressPage(compressed, codec);
    if (!uncompressed) {
      return { values: null, unsupportedCodec: codec };
    }

    if (pageType === 'DICTIONARY_PAGE') {
      const dictHdr = pageHeader[7] || {};
      const numDict = dictHdr[1] || 0;
      dictionary = decodePlainValues(uncompressed, 0, numDict, physType, schemaElem.typeLength);
      continue;
    }

    if (pageType === 'DATA_PAGE') {
      const dataHdr = pageHeader[5] || {};
      const numValues = dataHdr[1] || 0;
      const encoding = ENCODINGS[dataHdr[2]] || 'PLAIN';
      let cursor = 0;
      let defLevels = null;
      if (optional) {
        if (cursor + 4 > uncompressed.length) break;
        const defLen = uncompressed.readInt32LE(cursor);
        cursor += 4;
        const decodedDef = decodeRleHybrid(uncompressed.subarray(cursor, cursor + defLen), 0, 1, numValues);
        defLevels = decodedDef.values;
        cursor += defLen;
      }
      const nonNullCount = defLevels ? defLevels.filter((d) => d === 1).length : numValues;
      let nonNullVals = [];
      if (encoding === 'PLAIN') {
        nonNullVals = decodePlainValues(uncompressed, cursor, nonNullCount, physType, schemaElem.typeLength);
      } else if ((encoding === 'PLAIN_DICTIONARY' || encoding === 'RLE_DICTIONARY') && dictionary) {
        const bitWidth = uncompressed[cursor++];
        const indices = decodeRleHybrid(uncompressed, cursor, bitWidth, nonNullCount).values;
        nonNullVals = indices.map((idx) => (idx >= 0 && idx < dictionary.length ? dictionary[idx] : ''));
      } else {
        return { values: null, unsupportedEncoding: encoding };
      }
      let vi = 0;
      for (let i = 0; i < numValues && values.length < maxValues; i += 1) {
        if (defLevels && defLevels[i] === 0) {
          values.push('');
        } else {
          values.push(vi < nonNullVals.length ? nonNullVals[vi++] : '');
        }
      }
    }
  }
  return { values, unsupportedCodec: null };
}

function parseParquetBuffer(buf, maxRows = 5000) {
  if (buf.length < 12) {
    throw new Error('File too small to be a valid Apache Parquet file');
  }
  if (buf.subarray(0, 4).toString('ascii') !== 'PAR1' || buf.subarray(buf.length - 4).toString('ascii') !== 'PAR1') {
    throw new Error('Missing PAR1 magic header/footer');
  }
  const footerLen = buf.readUInt32LE(buf.length - 8);
  const footerStart = buf.length - 8 - footerLen;
  if (footerStart < 4) {
    throw new Error(`Invalid Parquet footer length: ${footerLen}`);
  }
  const reader = new ThriftCompactReader(buf, footerStart);
  const meta = reader.readStruct();

  const version = meta[1] || 1;
  const rawSchema = meta[2] || [];
  const totalRows = Number(meta[3] || 0);
  const rawRowGroups = meta[4] || [];
  const createdBy = meta[6] ? Buffer.from(meta[6]).toString('utf-8') : '';

  const leafSchema = [];
  for (let i = 1; i < rawSchema.length; i += 1) {
    const el = rawSchema[i];
    if (el[5] !== undefined && el[5] > 0) {
      continue;
    }
    leafSchema.push({
      name: el[4] ? Buffer.from(el[4]).toString('utf-8') : `col_${leafSchema.length + 1}`,
      type: PARQUET_TYPES[el[1]] || 'BYTE_ARRAY',
      typeLength: el[2] || 0,
      repetitionType: el[3] ?? 1,
    });
  }

  const columns = leafSchema.map((s) => s.name);
  const codecsFound = new Set();
  const rowGroupsSummary = rawRowGroups.map((rg, idx) => {
    const cols = rg[1] || [];
    const rgCodecs = new Set();
    for (const cc of cols) {
      const cm = cc[3] || {};
      const cName = CODECS[cm[4]] || `CODEC_${cm[4]}`;
      rgCodecs.add(cName);
      codecsFound.add(cName);
    }
    return {
      index: idx,
      numRows: Number(rg[3] || 0),
      totalByteSize: Number(rg[2] || 0),
      codecs: [...rgCodecs],
    };
  });

  const allRows = [];
  const decodeNotes = [];
  for (const rg of rawRowGroups) {
    if (allRows.length >= maxRows) break;
    const rgCols = rg[1] || [];
    const needed = Math.min(maxRows - allRows.length, Number(rg[3] || maxRows));
    const colArrays = [];
    let rgDecodable = true;
    for (let ci = 0; ci < leafSchema.length && ci < rgCols.length; ci += 1) {
      const colMeta = rgCols[ci][3] || {};
      const res = readColumnChunkValues(buf, colMeta, leafSchema[ci], needed);
      if (!res.values) {
        rgDecodable = false;
        if (res.unsupportedCodec) {
          decodeNotes.push(`Codec ${res.unsupportedCodec} inspected at metadata/schema level (native zero-dep decoder supports UNCOMPRESSED & GZIP pages).`);
        } else if (res.unsupportedEncoding) {
          decodeNotes.push(`Encoding ${res.unsupportedEncoding} inspected at metadata/schema level.`);
        }
        break;
      }
      colArrays.push(res.values);
    }
    if (!rgDecodable) {
      break;
    }
    const rowCount = colArrays.length ? Math.min(...colArrays.map((a) => a.length)) : 0;
    for (let r = 0; r < rowCount; r += 1) {
      allRows.push(colArrays.map((a) => a[r]));
    }
  }

  return {
    format: 'parquet',
    columns,
    rows: allRows,
    totalRows,
    truncated: totalRows > allRows.length,
    meta: {
      parquetVersion: version,
      createdBy,
      rowGroups: rowGroupsSummary,
      codecs: [...codecsFound],
      schema: leafSchema,
      notes: [...new Set(decodeNotes)],
    },
  };
}

module.exports = {
  parseParquetBuffer,
  ThriftCompactReader,
};
