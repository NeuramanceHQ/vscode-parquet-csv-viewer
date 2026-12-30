'use strict';

const crypto = require('node:crypto');
const { filterRows } = require('./tabular_parsers');
const { auditTable, passesLuhn } = require('./wasm_kernel');

const SSN_GLOBAL_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g;
const EIN_GLOBAL_RE = /\b(?:0[1-6]|1[0-6]|2[0-7]|3[0-9]|4[0-8]|5[0-9]|6[0-8]|7[1-7]|8[0-8]|9[0-589])-\d{7}\b/g;
const CARD_GLOBAL_RE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g;
const SECRET_GLOBAL_RE = new RegExp(
  '(?:AKIA|ASIA)[0-9A-Z]{16}' +
  '|Bearer\\s+[A-Za-z0-9._-]{20,}' +
  '|eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}' +
  '|(?:[srp]k)_(?:live|test)_[A-Za-z0-9]{16,}' +
  '|gh[pousr]_[A-Za-z0-9]{20,}',
  'g'
);

function redactPiiCell(value) {
  let text = String(value ?? '');
  text = text.replace(SECRET_GLOBAL_RE, '[REDACTED_SECRET]');
  text = text.replace(SSN_GLOBAL_RE, '[REDACTED_SSN]');
  text = text.replace(EIN_GLOBAL_RE, '[REDACTED_EIN]');
  text = text.replace(CARD_GLOBAL_RE, (m) => (passesLuhn(m) ? '[REDACTED_CARD]' : m));
  return text;
}

function parseSqlLikeQuery(sqlText) {
  const raw = String(sqlText || '').trim();
  if (!raw) {
    return { selectCols: null, whereClauses: [], orderBy: null, limit: null };
  }
  const m = raw.match(/^SELECT\s+(.+?)(?:\s+WHERE\s+(.+?))?(?:\s+ORDER\s+BY\s+([A-Za-z0-9_.-]+)(?:\s+(ASC|DESC))?)?(?:\s+LIMIT\s+(\d+))?$/i);
  if (!m) {
    return { selectCols: null, whereClauses: [raw], orderBy: null, limit: null };
  }
  const selRaw = m[1].trim();
  const selectCols = selRaw === '*'
    ? null
    : selRaw.split(',').map((s) => s.trim()).filter(Boolean);
  const whereClauses = m[2]
    ? m[2].split(/\s+AND\s+/i).map((s) => s.trim()).filter(Boolean)
    : [];
  const orderBy = m[3]
    ? { column: m[3].trim(), desc: String(m[4] || 'ASC').toUpperCase() === 'DESC' }
    : null;
  const limit = m[5] ? Math.max(1, parseInt(m[5], 10)) : null;
  return { selectCols, whereClauses, orderBy, limit };
}

function runSqlLikeTransform(columns, rows, query, opts = {}) {
  const parsed = parseSqlLikeQuery(query);
  let working = Array.isArray(rows) ? rows.map((r) => r.slice()) : [];
  for (const clause of parsed.whereClauses) {
    working = filterRows(columns, working, clause);
  }
  if (opts.trimNullRows) {
    working = working.filter((r) => r.some((cell) => String(cell ?? '').trim() !== ''));
  }
  if (opts.redactPii) {
    working = working.map((r) => r.map((cell) => redactPiiCell(cell)));
  }
  if (parsed.orderBy) {
    const idx = columns.findIndex((c) => c.toLowerCase() === parsed.orderBy.column.toLowerCase());
    if (idx !== -1) {
      const dir = parsed.orderBy.desc ? -1 : 1;
      working.sort((a, b) => {
        const va = String(a[idx] ?? '');
        const vb = String(b[idx] ?? '');
        const na = Number(va);
        const nb = Number(vb);
        const cmp = va !== '' && vb !== '' && Number.isFinite(na) && Number.isFinite(nb) ? na - nb : va.localeCompare(vb);
        return cmp * dir;
      });
    }
  }
  if (opts.dedupe) {
    const seen = new Set();
    const unique = [];
    for (const r of working) {
      const key = JSON.stringify(r);
      if (!seen.has(key)) {
        seen.add(key);
        unique.push(r);
      }
    }
    working = unique;
  }
  if (parsed.limit !== null) {
    working = working.slice(0, parsed.limit);
  }

  let outColumns = columns.slice();
  let outRows = working;
  if (parsed.selectCols && parsed.selectCols.length > 0) {
    const indices = [];
    const projectedCols = [];
    for (const reqCol of parsed.selectCols) {
      const idx = columns.findIndex((c) => c.toLowerCase() === reqCol.toLowerCase());
      if (idx !== -1) {
        indices.push(idx);
        projectedCols.push(columns[idx]);
      }
    }
    if (indices.length > 0) {
      outColumns = projectedCols;
      outRows = working.map((r) => indices.map((i) => r[i] ?? ''));
    }
  }

  const audit = auditTable(outColumns, outRows, opts.auditOpts || {});
  const receiptSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ columns: outColumns, rowCount: outRows.length, query, quality: audit.quality, balance: audit.balance }))
    .digest('hex');
  return {
    columns: outColumns,
    rows: outRows,
    rowCount: outRows.length,
    audit,
    receiptSha256
  };
}

function diffTables(baseTable, headTable, opts = {}) {
  const baseCols = baseTable.columns || [];
  const headCols = headTable.columns || [];
  const baseSet = new Set(baseCols);
  const headSet = new Set(headCols);
  const addedColumns = headCols.filter((c) => !baseSet.has(c));
  const removedColumns = baseCols.filter((c) => !headSet.has(c));
  const commonColumns = baseCols.filter((c) => headSet.has(c));

  const keyName = opts.keyColumn || commonColumns[0] || baseCols[0] || '';
  const baseKeyIdx = baseCols.indexOf(keyName);
  const headKeyIdx = headCols.indexOf(keyName);

  const baseMap = new Map();
  for (let i = 0; i < (baseTable.rows || []).length; i += 1) {
    const row = baseTable.rows[i];
    const k = baseKeyIdx !== -1 ? String(row[baseKeyIdx] ?? i) : String(i);
    baseMap.set(k, row);
  }
  const headMap = new Map();
  for (let i = 0; i < (headTable.rows || []).length; i += 1) {
    const row = headTable.rows[i];
    const k = headKeyIdx !== -1 ? String(row[headKeyIdx] ?? i) : String(i);
    headMap.set(k, row);
  }

  const addedKeys = [];
  const removedKeys = [];
  const modifiedRows = [];

  for (const k of headMap.keys()) {
    if (!baseMap.has(k)) {
      addedKeys.push(k);
    }
  }
  for (const [k, bRow] of baseMap.entries()) {
    if (!headMap.has(k)) {
      removedKeys.push(k);
      continue;
    }
    const hRow = headMap.get(k);
    const changes = [];
    for (const col of commonColumns) {
      const bVal = String(bRow[baseCols.indexOf(col)] ?? '');
      const hVal = String(hRow[headCols.indexOf(col)] ?? '');
      if (bVal !== hVal) {
        changes.push({ column: col, before: bVal, after: hVal });
      }
    }
    if (changes.length > 0) {
      modifiedRows.push({ key: k, changes });
    }
  }

  const baseAudit = auditTable(baseCols, baseTable.rows || []);
  const headAudit = auditTable(headCols, headTable.rows || []);
  const summary = {
    keyColumn: keyName,
    addedColumns,
    removedColumns,
    addedRowCount: addedKeys.length,
    removedRowCount: removedKeys.length,
    modifiedRowCount: modifiedRows.length,
    baseQuality: baseAudit.quality.verdict,
    headQuality: headAudit.quality.verdict,
    wasmKernelSha256: headAudit.wasmKernel.sha256
  };
  const receiptSha256 = crypto
    .createHash('sha256')
    .update(JSON.stringify({ summary, addedKeys, removedKeys, modifiedRows }))
    .digest('hex');

  return {
    summary,
    addedKeys,
    removedKeys,
    modifiedRows,
    baseAudit,
    headAudit,
    receiptSha256
  };
}

function formatDiffMarkdown(diff, entitlement) {
  const lines = [
    '# Neuramance Table Viewer Pro — Formal Table Diff & Audit Report',
    '',
    `- **Key Column:** \`${diff.summary.keyColumn}\``,
    `- **Schema Diff:** +${diff.summary.addedColumns.length} added / -${diff.summary.removedColumns.length} removed`,
    `- **Row Diff:** +${diff.summary.addedRowCount} added / -${diff.summary.removedRowCount} removed / ~${diff.summary.modifiedRowCount} modified`,
    `- **Wasm64 Table Audit:** Base=${diff.summary.baseQuality} -> Head=${diff.summary.headQuality} (\`${diff.summary.wasmKernelSha256}\`, 0 imports)`,
    `- **Entitlement Kernel SHA-256:** \`${entitlement.kernelMeta.sha256}\` (tier: \`${entitlement.tier}\`)`,
    `- **Receipt SHA-256:** \`${diff.receiptSha256}\``,
    ''
  ];
  if (diff.modifiedRows.length > 0) {
    lines.push('## Modified Rows', '', '| Key | Column | Before | After |', '| --- | --- | --- | --- |');
    for (const m of diff.modifiedRows.slice(0, 100)) {
      for (const ch of m.changes) {
        lines.push(`| \`${m.key}\` | \`${ch.column}\` | \`${ch.before}\` | \`${ch.after}\` |`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

module.exports = {
  redactPiiCell,
  parseSqlLikeQuery,
  runSqlLikeTransform,
  diffTables,
  formatDiffMarkdown
};
