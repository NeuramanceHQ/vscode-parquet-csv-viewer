import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

import extensionMod from '../src/extension.js';
import entitlementMod from '../src/entitlement.js';
import parquetMod from '../src/parquet_parser.js';
import proTransformMod from '../src/pro_transform.js';
import tabularMod from '../src/tabular_parsers.js';
import wasmMod from '../src/wasm_kernel.js';
import webviewMod from '../src/webview_html.js';

const { loadTableFile, ALLOWED_EXTERNAL_URLS } = extensionMod;
const { EntitlementWasmKernel, evaluateProAccess, createOfflineLicenseToken } = entitlementMod;
const { runSqlLikeTransform, diffTables, formatDiffMarkdown } = proTransformMod;
const { parseParquetBuffer } = parquetMod;
const {
  DEFAULT_WASM_PATH,
  TableAuditWasmKernel,
  auditTable,
  parseExactCents,
  passesLuhn,
} = wasmMod;
const {
  detectDelimiter,
  parseDelimited,
  parseJsonl,
  parseXlsxBuffer,
  profileColumns,
  filterRows,
  exportToCsv,
  exportToJsonl,
  exportToMarkdown,
} = tabularMod;
const { buildWebviewHtml } = webviewMod;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function writeVarint(out, value) {
  let n = BigInt(value);
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
}

function writeZigZag(out, value) {
  const n = BigInt(value);
  const zz = (n << 1n) ^ (n >> 63n);
  writeVarint(out, zz);
}

function encodeThriftStruct(fields) {
  const out = [];
  let lastId = 0;
  for (const [fieldId, type, val] of fields) {
    const delta = fieldId - lastId;
    if (delta > 0 && delta <= 15) {
      out.push((delta << 4) | type);
    } else {
      out.push(type);
      writeZigZag(out, fieldId);
    }
    lastId = fieldId;
    encodeThriftValue(out, type, val);
  }
  out.push(0);
  return Buffer.from(out);
}

function encodeThriftValue(out, type, val) {
  if (type === 5 || type === 6) {
    writeZigZag(out, val);
  } else if (type === 8) {
    const buf = Buffer.isBuffer(val) ? val : Buffer.from(String(val), 'utf-8');
    writeVarint(out, buf.length);
    for (const b of buf) out.push(b);
  } else if (type === 9) {
    const [elemType, items] = val;
    if (items.length < 15) {
      out.push((items.length << 4) | elemType);
    } else {
      out.push((15 << 4) | elemType);
      writeVarint(out, items.length);
    }
    for (const item of items) {
      encodeThriftValue(out, elemType, item);
    }
  } else if (type === 12) {
    const sub = Buffer.isBuffer(val) ? val : encodeThriftStruct(val);
    for (const b of sub) out.push(b);
  } else {
    throw new Error(`Unsupported test Thrift type ${type}`);
  }
}

function encodePlainByteArray(strings) {
  const parts = [];
  for (const s of strings) {
    const b = Buffer.from(s, 'utf-8');
    const len = Buffer.alloc(4);
    len.writeInt32LE(b.length, 0);
    parts.push(len, b);
  }
  return Buffer.concat(parts);
}

function encodePlainInt32(nums) {
  const buf = Buffer.alloc(nums.length * 4);
  nums.forEach((n, i) => buf.writeInt32LE(n, i * 4));
  return buf;
}

function encodePlainDouble(nums) {
  const buf = Buffer.alloc(nums.length * 8);
  nums.forEach((n, i) => buf.writeDoubleLE(n, i * 8));
  return buf;
}

function buildParquetFixture({ codecCode = 0, useDictionary = false }) {
  const chunks = [Buffer.from('PAR1', 'ascii')];
  let offset = 4;

  const idRaw = encodePlainInt32([101, 102, 103]);
  const idComp = codecCode === 2 ? zlib.gzipSync(idRaw) : idRaw;
  const idHdr = encodeThriftStruct([
    [1, 5, 0],
    [2, 5, idRaw.length],
    [3, 5, idComp.length],
    [5, 12, [[1, 5, 3], [2, 5, 0], [3, 5, 3], [4, 5, 3]]],
  ]);
  const idOffset = offset;
  chunks.push(idHdr, idComp);
  offset += idHdr.length + idComp.length;

  let cityDictOffset = 0;
  let cityDataOffset = offset;
  let cityTotalComp = 0;
  let cityTotalUncomp = 0;

  if (useDictionary) {
    const dictRaw = encodePlainByteArray(['Austin', 'Denver']);
    const dictComp = codecCode === 2 ? zlib.gzipSync(dictRaw) : dictRaw;
    const dictHdr = encodeThriftStruct([
      [1, 5, 2],
      [2, 5, dictRaw.length],
      [3, 5, dictComp.length],
      [7, 12, [[1, 5, 2], [2, 5, 0]]],
    ]);
    cityDictOffset = offset;
    chunks.push(dictHdr, dictComp);
    offset += dictHdr.length + dictComp.length;
    cityTotalComp += dictHdr.length + dictComp.length;
    cityTotalUncomp += dictHdr.length + dictRaw.length;

    const defRle = Buffer.from([0x03, 0x05]);
    const defLen = Buffer.alloc(4);
    defLen.writeInt32LE(defRle.length, 0);
    const idxData = Buffer.from([1, 0x03, 0x02]);
    const cityPageRaw = Buffer.concat([defLen, defRle, idxData]);
    const cityPageComp = codecCode === 2 ? zlib.gzipSync(cityPageRaw) : cityPageRaw;
    const cityPageHdr = encodeThriftStruct([
      [1, 5, 0],
      [2, 5, cityPageRaw.length],
      [3, 5, cityPageComp.length],
      [5, 12, [[1, 5, 3], [2, 5, 8], [3, 5, 3], [4, 5, 3]]],
    ]);
    cityDataOffset = offset;
    chunks.push(cityPageHdr, cityPageComp);
    offset += cityPageHdr.length + cityPageComp.length;
    cityTotalComp += cityPageHdr.length + cityPageComp.length;
    cityTotalUncomp += cityPageHdr.length + cityPageRaw.length;
  } else {
    const cityRaw = encodePlainByteArray(['Austin', 'Boston', 'Chicago']);
    const cityComp = codecCode === 2 ? zlib.gzipSync(cityRaw) : cityRaw;
    const cityHdr = encodeThriftStruct([
      [1, 5, 0],
      [2, 5, cityRaw.length],
      [3, 5, cityComp.length],
      [5, 12, [[1, 5, 3], [2, 5, 0], [3, 5, 3], [4, 5, 3]]],
    ]);
    cityDataOffset = offset;
    chunks.push(cityHdr, cityComp);
    offset += cityHdr.length + cityComp.length;
    cityTotalComp = cityHdr.length + cityComp.length;
    cityTotalUncomp = cityHdr.length + cityRaw.length;
  }

  const amtRaw = encodePlainDouble([19.5, 49.0, 99.25]);
  const amtComp = codecCode === 2 ? zlib.gzipSync(amtRaw) : amtRaw;
  const amtHdr = encodeThriftStruct([
    [1, 5, 0],
    [2, 5, amtRaw.length],
    [3, 5, amtComp.length],
    [5, 12, [[1, 5, 3], [2, 5, 0], [3, 5, 3], [4, 5, 3]]],
  ]);
  const amtOffset = offset;
  chunks.push(amtHdr, amtComp);
  offset += amtHdr.length + amtComp.length;

  const schemaElems = [
    encodeThriftStruct([[4, 8, 'root'], [5, 5, 3]]),
    encodeThriftStruct([[1, 5, 1], [3, 5, 0], [4, 8, 'id']]),
    encodeThriftStruct([[1, 5, 6], [3, 5, useDictionary ? 1 : 0], [4, 8, 'city']]),
    encodeThriftStruct([[1, 5, 5], [3, 5, 0], [4, 8, 'amount']]),
  ];

  const col1Meta = [
    [1, 5, 1],
    [2, 9, [5, [0]]],
    [3, 9, [8, ['id']]],
    [4, 5, codecCode],
    [5, 6, 3],
    [6, 6, idHdr.length + idRaw.length],
    [7, 6, idHdr.length + idComp.length],
    [9, 6, idOffset],
  ];
  const col2Meta = [
    [1, 5, 6],
    [2, 9, [5, [useDictionary ? 8 : 0]]],
    [3, 9, [8, ['city']]],
    [4, 5, codecCode],
    [5, 6, 3],
    [6, 6, cityTotalUncomp],
    [7, 6, cityTotalComp],
    [9, 6, cityDataOffset],
  ];
  if (cityDictOffset > 0) {
    col2Meta.push([11, 6, cityDictOffset]);
  }
  const col3Meta = [
    [1, 5, 5],
    [2, 9, [5, [0]]],
    [3, 9, [8, ['amount']]],
    [4, 5, codecCode],
    [5, 6, 3],
    [6, 6, amtHdr.length + amtRaw.length],
    [7, 6, amtHdr.length + amtComp.length],
    [9, 6, amtOffset],
  ];

  const rowGroup = encodeThriftStruct([
    [1, 9, [12, [
      encodeThriftStruct([[2, 6, idOffset], [3, 12, col1Meta]]),
      encodeThriftStruct([[2, 6, cityDataOffset], [3, 12, col2Meta]]),
      encodeThriftStruct([[2, 6, amtOffset], [3, 12, col3Meta]]),
    ]]],
    [2, 6, offset - 4],
    [3, 6, 3],
  ]);

  const footer = encodeThriftStruct([
    [1, 5, 2],
    [2, 9, [12, schemaElems]],
    [3, 6, 3],
    [4, 9, [12, [rowGroup]]],
    [6, 8, 'neuramance-test-writer'],
  ]);

  const footerLenBuf = Buffer.alloc(4);
  footerLenBuf.writeUInt32LE(footer.length, 0);
  chunks.push(footer, footerLenBuf, Buffer.from('PAR1', 'ascii'));
  return Buffer.concat(chunks);
}

function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf-8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8');
    const comp = zlib.deflateRawSync(raw);
    const crc = zlib.crc32(raw) >>> 0;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(8, 8);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    localParts.push(lh, nameBuf, comp);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    cdParts.push(cd, nameBuf);

    offset += lh.length + nameBuf.length + comp.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function buildXlsxFixture() {
  const workbookXml = '<?xml version="1.0" encoding="UTF-8"?><workbook><sheets><sheet name="Invoices" sheetId="1" r:id="rId1"/></sheets></workbook>';
  const sharedStringsXml = '<?xml version="1.0" encoding="UTF-8"?><sst count="4" uniqueCount="4"><si><t>vendor</t></si><si><t>amount</t></si><si><t>paid</t></si><si><t>Acme &amp; Co</t></si></sst>';
  const sheetXml = '<?xml version="1.0" encoding="UTF-8"?><worksheet><sheetData>'
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>'
    + '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2"><v>425.5</v></c><c r="C2" t="b"><v>1</v></c></row>'
    + '<row r="3"><c r="A3" t="inlineStr"><is><t>Beta Labs</t></is></c><c r="C3" t="b"><v>0</v></c></row>'
    + '</sheetData></worksheet>';
  return buildZip([
    ['xl/workbook.xml', workbookXml],
    ['xl/sharedStrings.xml', sharedStringsXml],
    ['xl/worksheets/sheet1.xml', sheetXml],
  ]);
}

test('parses UNCOMPRESSED Parquet with PLAIN and RLE_DICTIONARY plus optional nulls', () => {
  const buf = buildParquetFixture({ codecCode: 0, useDictionary: true });
  const tbl = parseParquetBuffer(buf, 500);
  assert.equal(tbl.format, 'parquet');
  assert.deepEqual(tbl.columns, ['id', 'city', 'amount']);
  assert.equal(tbl.totalRows, 3);
  assert.equal(tbl.truncated, false);
  assert.deepEqual(tbl.rows, [
    ['101', 'Austin', '19.5'],
    ['102', '', '49'],
    ['103', 'Denver', '99.25'],
  ]);
  assert.equal(tbl.meta.createdBy, 'neuramance-test-writer');
  assert.deepEqual(tbl.meta.codecs, ['UNCOMPRESSED']);
});

test('parses GZIP-compressed Parquet pages natively with zero dependencies', () => {
  const buf = buildParquetFixture({ codecCode: 2, useDictionary: false });
  const tbl = parseParquetBuffer(buf, 500);
  assert.equal(tbl.format, 'parquet');
  assert.deepEqual(tbl.columns, ['id', 'city', 'amount']);
  assert.deepEqual(tbl.rows, [
    ['101', 'Austin', '19.5'],
    ['102', 'Boston', '49'],
    ['103', 'Chicago', '99.25'],
  ]);
  assert.deepEqual(tbl.meta.codecs, ['GZIP']);
});

test('inspects SNAPPY Parquet schema and row groups gracefully without crashing', () => {
  const buf = buildParquetFixture({ codecCode: 1, useDictionary: false });
  const tbl = parseParquetBuffer(buf, 500);
  assert.equal(tbl.format, 'parquet');
  assert.deepEqual(tbl.columns, ['id', 'city', 'amount']);
  assert.equal(tbl.totalRows, 3);
  assert.equal(tbl.rows.length, 0);
  assert.deepEqual(tbl.meta.codecs, ['SNAPPY']);
  assert.ok(tbl.meta.notes.some((n) => n.includes('SNAPPY')));
});

test('parses real DEFLATE-compressed XLSX workbook with sharedStrings, booleans, inlineStr and sparse cells', () => {
  const buf = buildXlsxFixture();
  const tbl = parseXlsxBuffer(buf, 500);
  assert.equal(tbl.format, 'xlsx');
  assert.deepEqual(tbl.columns, ['vendor', 'amount', 'paid']);
  assert.deepEqual(tbl.rows, [
    ['Acme & Co', '425.5', 'true'],
    ['Beta Labs', '', 'false'],
  ]);
  assert.deepEqual(tbl.meta.sheets, ['Invoices']);
});

test('parses RFC 4180 CSV/TSV with BOM, quoted commas/newlines, JSONL union, profiling, filtering and exports', () => {
  const csv = '\uFEFFname,score,note\r\n"Alice, A.",98,"line1\n""quoted"""\r\nBob,72,ok\r\nCara,,pending\r\n';
  assert.equal(detectDelimiter(csv), ',');
  const parsedCsv = parseDelimited(csv, 100);
  assert.equal(parsedCsv.format, 'csv');
  assert.deepEqual(parsedCsv.columns, ['name', 'score', 'note']);
  assert.equal(parsedCsv.rows.length, 3);
  assert.equal(parsedCsv.rows[0][0], 'Alice, A.');
  assert.equal(parsedCsv.rows[0][2], 'line1\n"quoted"');

  const tsv = parseDelimited('k\tv\na\t1\nb\t2\n', 100, '\t');
  assert.equal(tsv.format, 'tsv');
  assert.deepEqual(tsv.rows, [['a', '1'], ['b', '2']]);

  const jsonl = parseJsonl('{"id":1,"city":"Austin"}\n{"id":2,"meta":{"ok":true}}\n');
  assert.deepEqual(jsonl.columns, ['id', 'city', 'meta']);
  assert.deepEqual(jsonl.rows[1], ['2', '', '{"ok":true}']);

  const stats = profileColumns(parsedCsv.columns, parsedCsv.rows);
  assert.equal(stats[1].inferredType, 'number');
  assert.equal(stats[1].nonNull, 2);
  assert.equal(stats[1].nulls, 1);
  assert.equal(stats[1].min, 72);
  assert.equal(stats[1].max, 98);
  assert.equal(stats[1].mean, 85);

  assert.equal(filterRows(parsedCsv.columns, parsedCsv.rows, 'score > 80').length, 1);
  assert.equal(filterRows(parsedCsv.columns, parsedCsv.rows, 'name ~= bob').length, 1);
  assert.equal(filterRows(parsedCsv.columns, parsedCsv.rows, 'pending').length, 1);

  const outCsv = exportToCsv(parsedCsv.columns, parsedCsv.rows);
  assert.ok(outCsv.includes('"Alice, A."'));
  const outJsonl = exportToJsonl(parsedCsv.columns, parsedCsv.rows);
  assert.equal(JSON.parse(outJsonl.trim().split('\n')[1]).score, '72');
  const outMd = exportToMarkdown(parsedCsv.columns, parsedCsv.rows);
  assert.ok(outMd.startsWith('| name | score | note |\n| --- | --- | --- |\n'));
});

test('builds strict-CSP XSS-safe webview HTML and loads all file formats end-to-end', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-table-viewer-'));
  try {
    const pqPath = path.join(tmpDir, 'sample.parquet');
    const xlsxPath = path.join(tmpDir, 'sample.xlsx');
    fs.writeFileSync(pqPath, buildParquetFixture({ codecCode: 2, useDictionary: true }));
    fs.writeFileSync(xlsxPath, buildXlsxFixture());

    const loadedPq = loadTableFile(pqPath, 500);
    assert.equal(loadedPq.format, 'parquet');
    assert.equal(loadedPq.rows.length, 3);
    assert.equal(loadedPq.stats.length, 3);
    assert.equal(loadedPq.audit.quality.verdict, 'PASS');
    assert.equal(loadedPq.audit.wasmKernel.importCount, 0);

    const loadedXlsx = loadTableFile(xlsxPath, 500);
    assert.equal(loadedXlsx.format, 'xlsx');
    assert.equal(loadedXlsx.rows[0][0], 'Acme & Co');
    assert.equal(loadedXlsx.audit.quality.verdict, 'PASS');

    const html = buildWebviewHtml('<script>alert(1)</script>.csv', {
      format: 'csv',
      columns: ['a'],
      rows: [['</script><img src=x onerror=alert(1)>']],
      totalRows: 1,
      stats: [],
      audit: loadedPq.audit,
      meta: {},
    });
    assert.match(html, /Content-Security-Policy" content="default-src 'none'; style-src 'nonce-[0-9a-f]{32}'; script-src 'nonce-[0-9a-f]{32}';"/);
    assert.ok(!html.includes('innerHTML'));
    assert.ok(html.includes('tabAudit'));
    assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;.csv'));
    assert.ok(!html.includes('</script><img'));
    assert.ok(ALLOWED_EXTERNAL_URLS.has('https://verify.neuramance.com/#pricing'));
    assert.ok(ALLOWED_EXTERNAL_URLS.has('https://buy.stripe.com/fZueVcgVJ0R78ms6SIeUU0h'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('packages deterministic byte-identical OPC .vsix with zero deps and zero comments/docstrings', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'));
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.devDependencies, undefined);

  const run1 = JSON.parse(execFileSync('python3', ['-W', 'error', path.join(ROOT, 'scripts/build_vsix.py')], {
    encoding: 'utf-8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  }));
  const run2 = JSON.parse(execFileSync('python3', ['-W', 'error', path.join(ROOT, 'scripts/build_vsix.py')], {
    encoding: 'utf-8',
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  }));
  const pkgVer = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8')).version;
  assert.equal(run1.sha256, run2.sha256);
  assert.equal(run1.entry_count, 16);
  assert.ok(run1.vsix_path.endsWith(`neuramance-table-viewer-${pkgVer}.vsix`));
  assert.ok(run1.entries.includes('[Content_Types].xml'));
  assert.ok(run1.entries.includes('extension.vsixmanifest'));
  assert.ok(run1.entries.includes('extension/src/parquet_parser.js'));
  assert.ok(run1.entries.includes('extension/src/wasm_kernel.js'));
  assert.ok(run1.entries.includes('extension/src/entitlement.js'));
  assert.ok(run1.entries.includes('extension/src/pro_transform.js'));
  assert.ok(run1.entries.includes('extension/wasm/table_audit_kernel.wasm'));
  assert.ok(run1.entries.includes('extension/wasm/entitlement_kernel.wasm'));
  assert.ok(!run1.entries.some((e) => e.includes('test/') || e.includes('scripts/')));

  const vsixBuf = fs.readFileSync(run1.vsix_path);
  assert.equal(crypto.createHash('sha256').update(vsixBuf).digest('hex'), run1.sha256);

  const jsFiles = [
    ...fs.readdirSync(path.join(ROOT, 'src')).map((f) => path.join(ROOT, 'src', f)),
    path.join(ROOT, 'test/test_viewer.mjs'),
  ];
  const blockMarker = String.fromCharCode(47, 42);
  for (const file of jsFiles) {
    const src = fs.readFileSync(file, 'utf-8');
    assert.ok(!/^\s*\/\//m.test(src), `Unexpected line comment in ${file}`);
    assert.ok(!src.includes(blockMarker), `Unexpected block comment in ${file}`);
  }
});

test('Wasm64 TableAuditKernel has 0 imports, idris2ts section, <= 128 KiB, and 0 memory growth across 10,000 calls', () => {
  const kernel = new TableAuditWasmKernel(DEFAULT_WASM_PATH);
  assert.equal(kernel.importCount, 0);
  assert.ok(kernel.idrcSectionBytes > 0);
  assert.ok(kernel.sizeBytes <= 131072, `Expected <= 131072 B, got ${kernel.sizeBytes}`);

  const pagesBefore = kernel.memoryPages();
  for (let i = 0; i < 10000; i += 1) {
    const q = kernel.auditTableQuality({
      totalRows: 100,
      totalCols: 4,
      nullCells: 10,
      maxNullBps: 2000,
      typeMismatchCells: 0,
      ssnHits: 0,
      einHits: 0,
      ccLuhnHits: 0,
      secretKeyHits: 0,
      maxPiiFindings: 0,
    });
    assert.equal(q.verdict, 'PASS');
    assert.equal(q.proof_erased, true);
    assert.equal(q.totality, 'total');
  }
  const pagesAfter = kernel.memoryPages();
  assert.equal(pagesAfter, pagesBefore, `Memory grew from ${pagesBefore} to ${pagesAfter} pages`);
});

test('detects PII (SSN, EIN, Luhn card), secret keys, schema type mismatches, and exact-cent financial balance', () => {
  assert.equal(passesLuhn('4111-1111-1111-1111'), true);
  assert.equal(passesLuhn('4111-1111-1111-1112'), false);
  assert.equal(parseExactCents('$1,234.56'), 123456n);
  assert.equal(parseExactCents('(42.10)'), -4210n);

  const piiAudit = auditTable(
    ['name', 'tax_id', 'ein', 'card'],
    [['Alice', '123-45-6789', '12-3456789', '4111-1111-1111-1111']]
  );
  assert.equal(piiAudit.quality.verdict, 'FAIL');
  assert.equal(piiAudit.quality.code, 'PII_LIMIT_EXCEEDED');
  assert.equal(piiAudit.counts.ssnHits, 1);
  assert.equal(piiAudit.counts.einHits, 1);
  assert.equal(piiAudit.counts.ccLuhnHits, 1);

  const fakeAwsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';
  const secretAudit = auditTable(['env', 'val'], [['prod', fakeAwsKey]]);
  assert.equal(secretAudit.quality.verdict, 'FAIL');
  assert.equal(secretAudit.quality.code, 'SECRET_KEY_LEAK_DETECTED');
  assert.equal(secretAudit.counts.secretKeyHits, 1);

  const mismatchAudit = auditTable(
    ['id', 'score'],
    [['1', '10'], ['2', '20'], ['3', '30'], ['4', 'not_a_number']]
  );
  assert.equal(mismatchAudit.quality.verdict, 'WARN');
  assert.equal(mismatchAudit.quality.code, 'SCHEMA_TYPE_MISMATCH');
  assert.equal(mismatchAudit.counts.typeMismatchCells, 1);

  const balancedLedger = auditTable(
    ['account', 'debit', 'credit', 'assets', 'liabilities', 'equity'],
    [
      ['Cash', '0.10', '0.00', '100.10', '40.00', '60.10'],
      ['AR', '0.20', '0.30', '200.20', '100.20', '100.00'],
    ]
  );
  assert.equal(balancedLedger.quality.verdict, 'PASS');
  assert.equal(balancedLedger.balance.status, 'VERIFIED_BALANCED');
  assert.equal(balancedLedger.balance.balanced, true);
  assert.equal(balancedLedger.balance.dc_diff_cents, 0);
  assert.equal(balancedLedger.balance.bs_diff_cents, 0);

  const unbalancedLedger = auditTable(
    ['account', 'debit', 'credit', 'assets', 'liabilities', 'equity'],
    [['Cash', '100.01', '100.00', '500.00', '200.00', '300.00']]
  );
  assert.equal(unbalancedLedger.balance.status, 'DEBIT_CREDIT_IMBALANCE');
  assert.equal(unbalancedLedger.balance.balanced, false);
  assert.equal(unbalancedLedger.balance.dc_diff_cents, 1);

  const unbalancedBs = auditTable(
    ['assets', 'liabilities', 'equity'],
    [['500.00', '200.00', '299.00']]
  );
  assert.equal(unbalancedBs.balance.status, 'BALANCE_SHEET_IMBALANCE');
  assert.equal(unbalancedBs.balance.balanced, false);
  assert.equal(unbalancedBs.balance.bs_diff_cents, 100);
});

test('Wasm64 entitlement kernel and Pro SQL-like PII-redacted transform + multi-table diff work deterministically', () => {
  const ek = new EntitlementWasmKernel();
  assert.equal(ek.sha256, 'b6c9bbe592b72717f6af3b2689e7c597d223d57954fa75891f6e8b8dee4050e9');
  assert.equal(ek.importCount, 0);
  assert.ok(ek.idrcSectionBytes > 0);

  const live = evaluateProAccess('nv_live_0123456789abcdef', { serviceCode: 1 });
  assert.equal(live.active, true);
  assert.equal(live.tier, 'pro');

  const offlineTok = createOfflineLicenseToken({ svc: 0, tier: 2, exp: 2500000000, rev: 0, sub: 'pass-test' });
  const tokRes = evaluateProAccess(offlineTok, { serviceCode: 1 });
  assert.equal(tokRes.active, true);
  assert.equal(tokRes.tier, 'pro');

  const cols = ['id', 'owner', 'tax_id', 'amount'];
  const rows = [
    ['1', 'Alice', '123-45-6789', '250.00'],
    ['2', 'Bob', '12-3456789', '50.00'],
    ['1', 'Alice', '123-45-6789', '250.00'],
    ['3', 'Cara', 'clean', '400.00'],
  ];
  const xform = runSqlLikeTransform(
    cols,
    rows,
    'SELECT id, owner, tax_id, amount WHERE amount >= 200 ORDER BY amount DESC LIMIT 5',
    { redactPii: true, dedupe: true }
  );
  assert.equal(xform.rowCount, 2);
  assert.equal(xform.rows[0][1], 'Cara');
  assert.equal(xform.rows[1][2], '[REDACTED_SSN]');
  assert.equal(xform.audit.quality.verdict, 'PASS');
  assert.match(xform.receiptSha256, /^[0-9a-f]{64}$/);

  const baseTbl = { fileName: 'v1.csv', columns: ['id', 'amount'], rows: [['1', '100'], ['2', '200']] };
  const headTbl = { fileName: 'v2.csv', columns: ['id', 'amount', 'currency'], rows: [['1', '150', 'USD'], ['3', '300', 'USD']] };
  const diff = diffTables(baseTbl, headTbl);
  assert.deepEqual(diff.summary.addedColumns, ['currency']);
  assert.equal(diff.summary.addedRowCount, 1);
  assert.equal(diff.summary.removedRowCount, 1);
  assert.equal(diff.summary.modifiedRowCount, 1);
  const md = formatDiffMarkdown(diff, live);
  assert.match(md, /Neuramance Table Viewer Pro/);
  assert.match(md, /150/);
});
