'use strict';

const zlib = require('node:zlib');

function detectDelimiter(sample) {
  const firstLine = (sample.split(/\r?\n/).find((l) => l.trim().length > 0)) || '';
  const candidates = [',', '\t', ';', '|'];
  let best = ',';
  let bestScore = -1;
  for (const delim of candidates) {
    let inQuotes = false;
    let count = 0;
    for (let i = 0; i < firstLine.length; i += 1) {
      const ch = firstLine[i];
      if (ch === '"') {
        inQuotes = !inQuotes;
      } else if (ch === delim && !inQuotes) {
        count += 1;
      }
    }
    if (count > bestScore) {
      bestScore = count;
      best = delim;
    }
  }
  return bestScore > 0 ? best : ',';
}

function parseDelimited(text, maxRows = 5000, forcedDelim = null) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const delim = forcedDelim || detectDelimiter(clean.slice(0, 8192));
  const rawRows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let truncated = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') {
        i += 1;
      }
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') {
        rawRows.push(row);
        if (rawRows.length > maxRows) {
          truncated = true;
          row = [];
          break;
        }
      }
      row = [];
    } else {
      field += ch;
    }
  }
  if (!truncated && (field.length > 0 || row.length > 0)) {
    row.push(field);
    if (row.length > 1 || row[0] !== '') {
      rawRows.push(row);
    }
  }
  if (rawRows.length === 0) {
    return { format: forcedDelim === '\t' ? 'tsv' : 'csv', columns: [], rows: [], totalRows: 0, truncated: false, meta: { delimiter: delim } };
  }
  const columns = rawRows[0].map((c, idx) => (c.trim() ? c.trim() : `col_${idx + 1}`));
  const dataRows = rawRows.slice(1, maxRows + 1).map((r) => {
    const out = new Array(columns.length);
    for (let i = 0; i < columns.length; i += 1) {
      out[i] = i < r.length ? r[i] : '';
    }
    return out;
  });
  return {
    format: delim === '\t' ? 'tsv' : 'csv',
    columns,
    rows: dataRows,
    totalRows: dataRows.length,
    truncated,
    meta: { delimiter: delim },
  };
}

function parseJsonl(text, maxRows = 5000) {
  const lines = text.split(/\r?\n/);
  const parsed = [];
  const colSet = new Set();
  let truncated = false;
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }
    if (parsed.length >= maxRows) {
      truncated = true;
      break;
    }
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
      for (const k of Object.keys(obj)) {
        colSet.add(k);
      }
      parsed.push(obj);
    } else {
      colSet.add('value');
      parsed.push({ value: obj });
    }
  }
  const columns = [...colSet];
  const rows = parsed.map((obj) =>
    columns.map((c) => {
      const v = obj[c];
      if (v === undefined || v === null) {
        return '';
      }
      return typeof v === 'object' ? JSON.stringify(v) : String(v);
    })
  );
  return { format: 'jsonl', columns, rows, totalRows: rows.length, truncated, meta: {} };
}

function readZipEntries(buf) {
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error('Invalid XLSX/ZIP archive: EOCD not found');
  }
  const totalEntries = buf.readUInt16LE(eocdOffset + 10);
  const cdOffset = buf.readUInt32LE(eocdOffset + 16);
  const entries = new Map();
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > buf.length || buf.readUInt32LE(pos) !== 0x02014b50) {
      break;
    }
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localHeaderOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf-8');
    pos += 46 + nameLen + extraLen + commentLen;
    if (localHeaderOffset + 30 > buf.length || buf.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const lNameLen = buf.readUInt16LE(localHeaderOffset + 26);
    const lExtraLen = buf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lNameLen + lExtraLen;
    const compData = buf.subarray(dataStart, dataStart + compSize);
    if (method === 0) {
      entries.set(name, compData);
    } else if (method === 8) {
      entries.set(name, zlib.inflateRawSync(compData));
    }
  }
  return entries;
}

function unescapeXml(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function colRefToIndex(ref) {
  const letters = (ref.match(/^[A-Z]+/i) || ['A'])[0].toUpperCase();
  let n = 0;
  for (let i = 0; i < letters.length; i += 1) {
    n = n * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, n - 1);
}

function parseXlsxBuffer(buf, maxRows = 5000) {
  const entries = readZipEntries(buf);
  const sharedStrings = [];
  const ssBuf = entries.get('xl/sharedStrings.xml');
  if (ssBuf) {
    const ssXml = ssBuf.toString('utf-8');
    for (const siMatch of ssXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/gi)) {
      const parts = [...siMatch[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map((m) => unescapeXml(m[1]));
      sharedStrings.push(parts.join(''));
    }
  }
  const sheetNames = [];
  const wbBuf = entries.get('xl/workbook.xml');
  if (wbBuf) {
    const wbXml = wbBuf.toString('utf-8');
    for (const m of wbXml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/gi)) {
      sheetNames.push(unescapeXml(m[1]));
    }
  }
  const sheetKey = entries.has('xl/worksheets/sheet1.xml')
    ? 'xl/worksheets/sheet1.xml'
    : [...entries.keys()].find((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k));
  if (!sheetKey) {
    throw new Error('XLSX workbook contains no worksheet XML');
  }
  const sheetXml = entries.get(sheetKey).toString('utf-8');
  const rawRows = [];
  let maxCols = 0;
  let truncated = false;

  for (const rowMatch of sheetXml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gi)) {
    if (rawRows.length > maxRows) {
      truncated = true;
      break;
    }
    const rowCells = [];
    for (const cMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/gi)) {
      const attrs = cMatch[1];
      const inner = cMatch[2];
      const refM = attrs.match(/\br="([A-Z]+\d+)"/i);
      const typeM = attrs.match(/\bt="([^"]+)"/i);
      const colIdx = refM ? colRefToIndex(refM[1]) : rowCells.length;
      const cellType = typeM ? typeM[1] : '';
      let val = '';
      if (cellType === 'inlineStr') {
        val = [...inner.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/gi)].map((m) => unescapeXml(m[1])).join('');
      } else {
        const vMatch = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i);
        const rawVal = vMatch ? unescapeXml(vMatch[1]) : '';
        if (cellType === 's') {
          const idx = Number.parseInt(rawVal, 10);
          val = Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          val = rawVal === '1' ? 'true' : 'false';
        } else {
          val = rawVal;
        }
      }
      while (rowCells.length <= colIdx) {
        rowCells.push('');
      }
      rowCells[colIdx] = val;
    }
    if (rowCells.some((c) => c !== '')) {
      maxCols = Math.max(maxCols, rowCells.length);
      rawRows.push(rowCells);
    }
  }
  if (rawRows.length === 0) {
    return { format: 'xlsx', columns: [], rows: [], totalRows: 0, truncated: false, meta: { sheets: sheetNames } };
  }
  const columns = [];
  for (let i = 0; i < maxCols; i += 1) {
    const hdr = (rawRows[0][i] || '').trim();
    columns.push(hdr || `col_${i + 1}`);
  }
  const dataRows = rawRows.slice(1, maxRows + 1).map((r) => {
    const out = new Array(columns.length);
    for (let i = 0; i < columns.length; i += 1) {
      out[i] = i < r.length ? r[i] : '';
    }
    return out;
  });
  return {
    format: 'xlsx',
    columns,
    rows: dataRows,
    totalRows: dataRows.length,
    truncated,
    meta: { sheets: sheetNames, activeSheet: sheetNames[0] || 'Sheet1' },
  };
}

function profileColumns(columns, rows) {
  return columns.map((name, idx) => {
    let nonNull = 0;
    let numCount = 0;
    let minVal = Infinity;
    let maxVal = -Infinity;
    let sumVal = 0;
    const distinct = new Set();
    for (const r of rows) {
      const cell = r[idx];
      if (cell === null || cell === undefined || String(cell).trim() === '') {
        continue;
      }
      nonNull += 1;
      const s = String(cell);
      if (distinct.size < 10000) {
        distinct.add(s);
      }
      const n = Number(s);
      if (s !== '' && Number.isFinite(n)) {
        numCount += 1;
        if (n < minVal) minVal = n;
        if (n > maxVal) maxVal = n;
        sumVal += n;
      }
    }
    const isNumeric = nonNull > 0 && numCount === nonNull;
    return {
      name,
      nonNull,
      nulls: rows.length - nonNull,
      distinct: distinct.size,
      inferredType: nonNull === 0 ? 'empty' : isNumeric ? 'number' : 'string',
      min: isNumeric ? minVal : null,
      max: isNumeric ? maxVal : null,
      mean: isNumeric ? Number((sumVal / numCount).toFixed(4)) : null,
    };
  });
}

function filterRows(columns, rows, expr) {
  const q = String(expr || '').trim();
  if (!q) {
    return rows;
  }
  const opMatch = q.match(/^([A-Za-z0-9_.-]+)\s*(==|!=|>=|<=|>|<|~=)\s*(.+)$/);
  if (opMatch) {
    const colIdx = columns.findIndex((c) => c.toLowerCase() === opMatch[1].toLowerCase());
    if (colIdx !== -1) {
      const op = opMatch[2];
      const rhsRaw = opMatch[3].trim().replace(/^["']|["']$/g, '');
      const rhsNum = Number(rhsRaw);
      const rhsIsNum = rhsRaw !== '' && Number.isFinite(rhsNum);
      return rows.filter((r) => {
        const cell = String(r[colIdx] ?? '');
        const cellNum = Number(cell);
        const bothNum = rhsIsNum && cell !== '' && Number.isFinite(cellNum);
        if (op === '==') return bothNum ? cellNum === rhsNum : cell.toLowerCase() === rhsRaw.toLowerCase();
        if (op === '!=') return bothNum ? cellNum !== rhsNum : cell.toLowerCase() !== rhsRaw.toLowerCase();
        if (op === '>') return bothNum ? cellNum > rhsNum : cell > rhsRaw;
        if (op === '<') return bothNum ? cellNum < rhsNum : cell < rhsRaw;
        if (op === '>=') return bothNum ? cellNum >= rhsNum : cell >= rhsRaw;
        if (op === '<=') return bothNum ? cellNum <= rhsNum : cell <= rhsRaw;
        if (op === '~=') return cell.toLowerCase().includes(rhsRaw.toLowerCase());
        return true;
      });
    }
  }
  const needle = q.toLowerCase();
  return rows.filter((r) => r.some((cell) => String(cell ?? '').toLowerCase().includes(needle)));
}

function csvEscape(v) {
  const s = String(v ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function exportToCsv(columns, rows) {
  const lines = [columns.map(csvEscape).join(',')];
  for (const r of rows) {
    lines.push(r.map(csvEscape).join(','));
  }
  return lines.join('\n') + '\n';
}

function exportToJsonl(columns, rows) {
  return rows
    .map((r) => {
      const obj = {};
      for (let i = 0; i < columns.length; i += 1) {
        obj[columns[i]] = r[i] ?? '';
      }
      return JSON.stringify(obj);
    })
    .join('\n') + (rows.length ? '\n' : '');
}

function exportToMarkdown(columns, rows, limit = 200) {
  if (!columns.length) {
    return '';
  }
  const esc = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
  const lines = [
    '| ' + columns.map(esc).join(' | ') + ' |',
    '| ' + columns.map(() => '---').join(' | ') + ' |',
  ];
  for (const r of rows.slice(0, limit)) {
    lines.push('| ' + r.map(esc).join(' | ') + ' |');
  }
  return lines.join('\n') + '\n';
}

module.exports = {
  detectDelimiter,
  parseDelimited,
  parseJsonl,
  parseXlsxBuffer,
  profileColumns,
  filterRows,
  exportToCsv,
  exportToJsonl,
  exportToMarkdown,
};
