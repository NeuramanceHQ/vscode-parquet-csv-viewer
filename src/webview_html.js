'use strict';

const crypto = require('node:crypto');

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function buildWebviewHtml(fileName, payload) {
  const nonce = crypto.randomBytes(16).toString('hex');
  const csp = `default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';`;
  const dataJson = safeJsonForScript(payload);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escapeHtml(fileName)}</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family, sans-serif); font-size: 13px; color: var(--vscode-editor-foreground); background: var(--vscode-editor-background); margin: 0; padding: 12px; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; margin-bottom: 10px; }
  .badge { padding: 2px 8px; border-radius: 4px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-weight: 600; font-size: 11px; }
  input { background: var(--vscode-input-background); color: var(--vscode-input-foreground); border: 1px solid var(--vscode-input-border, #555); padding: 4px 8px; border-radius: 3px; min-width: 240px; }
  button { background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; padding: 5px 10px; border-radius: 3px; cursor: pointer; font-size: 12px; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.sec { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
  .tabs { display: flex; gap: 6px; margin-bottom: 8px; }
  .wrap { overflow: auto; max-height: calc(100vh - 150px); border: 1px solid var(--vscode-panel-border, #444); }
  table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
  th, td { border-bottom: 1px solid var(--vscode-panel-border, #333); border-right: 1px solid var(--vscode-panel-border, #2a2a2a); padding: 4px 8px; text-align: left; max-width: 360px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  th { position: sticky; top: 0; background: var(--vscode-editorWidget-background, #1e1e1e); cursor: pointer; user-select: none; }
  tr:nth-child(even) td { background: rgba(128, 128, 128, 0.05); }
  .note { padding: 8px; margin-bottom: 8px; border-left: 3px solid var(--vscode-notificationsInfoIcon-foreground, #3794ff); background: rgba(55, 148, 255, 0.08); }
  .foot { margin-top: 8px; display: flex; justify-content: space-between; align-items: center; font-size: 11px; opacity: 0.8; }
  .foot a { color: var(--vscode-textLink-foreground); text-decoration: none; }
</style>
</head>
<body>
  <div class="bar">
    <span class="badge" id="fmtBadge"></span>
    <span class="badge" id="auditBadge"></span>
    <span id="rowMeta"></span>
    <input id="filterInput" type="text" placeholder='Filter: text or col > 100 or status == "paid"' />
    <button class="sec" id="prevBtn">Prev</button>
    <span id="pageMeta"></span>
    <button class="sec" id="nextBtn">Next</button>
    <button id="exportCsvBtn">Export CSV</button>
    <button class="sec" id="exportJsonlBtn">Export JSONL</button>
    <button class="sec" id="exportMdBtn">Copy Markdown</button>
    <button class="sec" id="proActionBtn">SQL / Diff (Pro)</button>
  </div>
  <div class="tabs">
    <button class="sec" id="tabData">Data Grid</button>
    <button class="sec" id="tabStats">Column Stats</button>
    <button class="sec" id="tabAudit">Audit (Wasm64)</button>
    <button class="sec" id="tabSchema">Schema &amp; Metadata</button>
  </div>
  <div id="notesBox"></div>
  <div class="wrap" id="stage"></div>
  <div class="foot">
    <span>Zero-login local viewer · 0 network calls on file open</span>
    <span><a href="#" id="activateLink">Activate Pro Key</a> · <a href="#" id="proLink">Unlock Pro SQL Transform &amp; Multi-Table Diff ($19 Pass)</a></span>
  </div>
<script nonce="${nonce}">
(function () {
  const vscode = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  const DATA = ${dataJson};
  const pageSize = DATA.pageSize || 100;
  let activeTab = 'data';
  let sortCol = -1;
  let sortAsc = true;
  let page = 0;
  let filtered = DATA.rows.slice();

  const stage = document.getElementById('stage');
  const fmtBadge = document.getElementById('fmtBadge');
  const auditBadge = document.getElementById('auditBadge');
  const rowMeta = document.getElementById('rowMeta');
  const pageMeta = document.getElementById('pageMeta');
  const filterInput = document.getElementById('filterInput');
  const notesBox = document.getElementById('notesBox');

  fmtBadge.textContent = String(DATA.format || 'table').toUpperCase();
  if (DATA.audit && DATA.audit.quality) {
    const q = DATA.audit.quality;
    const b = DATA.audit.balance;
    const balTxt = b && b.applicable ? (b.balanced ? ' · BALANCED' : ' · IMBALANCE') : '';
    auditBadge.textContent = 'Wasm64: ' + q.verdict + balTxt + ' · 0 imports';
  } else {
    auditBadge.textContent = 'Wasm64: READY';
  }
  if (DATA.meta && Array.isArray(DATA.meta.notes) && DATA.meta.notes.length) {
    for (const n of DATA.meta.notes) {
      const div = document.createElement('div');
      div.className = 'note';
      div.textContent = n;
      notesBox.appendChild(div);
    }
  }

  function applyFilter(expr) {
    const q = String(expr || '').trim();
    if (!q) {
      filtered = DATA.rows.slice();
    } else {
      const m = q.match(/^([A-Za-z0-9_.-]+)\\s*(==|!=|>=|<=|>|<|~=)\\s*(.+)$/);
      const colIdx = m ? DATA.columns.findIndex((c) => c.toLowerCase() === m[1].toLowerCase()) : -1;
      if (m && colIdx !== -1) {
        const op = m[2];
        const rhsRaw = m[3].trim().replace(/^["']|["']$/g, '');
        const rhsNum = Number(rhsRaw);
        const rhsIsNum = rhsRaw !== '' && Number.isFinite(rhsNum);
        filtered = DATA.rows.filter((r) => {
          const cell = String(r[colIdx] ?? '');
          const cn = Number(cell);
          const both = rhsIsNum && cell !== '' && Number.isFinite(cn);
          if (op === '==') return both ? cn === rhsNum : cell.toLowerCase() === rhsRaw.toLowerCase();
          if (op === '!=') return both ? cn !== rhsNum : cell.toLowerCase() !== rhsRaw.toLowerCase();
          if (op === '>') return both ? cn > rhsNum : cell > rhsRaw;
          if (op === '<') return both ? cn < rhsNum : cell < rhsRaw;
          if (op === '>=') return both ? cn >= rhsNum : cell >= rhsRaw;
          if (op === '<=') return both ? cn <= rhsNum : cell <= rhsRaw;
          if (op === '~=') return cell.toLowerCase().includes(rhsRaw.toLowerCase());
          return true;
        });
      } else {
        const low = q.toLowerCase();
        filtered = DATA.rows.filter((r) => r.some((v) => String(v ?? '').toLowerCase().includes(low)));
      }
    }
    if (sortCol >= 0) {
      filtered.sort((a, b) => {
        const va = String(a[sortCol] ?? '');
        const vb = String(b[sortCol] ?? '');
        const na = Number(va), nb = Number(vb);
        const cmp = va !== '' && vb !== '' && Number.isFinite(na) && Number.isFinite(nb) ? na - nb : va.localeCompare(vb);
        return sortAsc ? cmp : -cmp;
      });
    }
    page = 0;
    render();
  }

  function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function renderTable(headers, rows, clickableHeaders) {
    const tbl = document.createElement('table');
    const thead = document.createElement('thead');
    const trH = document.createElement('tr');
    headers.forEach((h, idx) => {
      const th = document.createElement('th');
      th.textContent = clickableHeaders && idx === sortCol ? h + (sortAsc ? ' ▲' : ' ▼') : h;
      if (clickableHeaders) {
        th.addEventListener('click', () => {
          if (sortCol === idx) sortAsc = !sortAsc; else { sortCol = idx; sortAsc = true; }
          applyFilter(filterInput.value);
        });
      }
      trH.appendChild(th);
    });
    thead.appendChild(trH);
    tbl.appendChild(thead);
    const tbody = document.createElement('tbody');
    for (const r of rows) {
      const tr = document.createElement('tr');
      for (const cell of r) {
        const td = document.createElement('td');
        td.textContent = String(cell ?? '');
        td.title = String(cell ?? '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    tbl.appendChild(tbody);
    stage.appendChild(tbl);
  }

  function render() {
    clearEl(stage);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    page = Math.min(page, totalPages - 1);
    rowMeta.textContent = filtered.length + ' / ' + DATA.totalRows + ' rows · ' + DATA.columns.length + ' cols';
    pageMeta.textContent = 'Page ' + (page + 1) + ' / ' + totalPages;
    if (activeTab === 'data') {
      const slice = filtered.slice(page * pageSize, (page + 1) * pageSize);
      renderTable(DATA.columns, slice, true);
    } else if (activeTab === 'stats') {
      const rows = (DATA.stats || []).map((s) => [s.name, s.inferredType, s.nonNull, s.nulls, s.distinct, s.min ?? '', s.max ?? '', s.mean ?? '']);
      renderTable(['Column', 'Type', 'Non-Null', 'Nulls', 'Distinct', 'Min', 'Max', 'Mean'], rows, false);
    } else if (activeTab === 'audit') {
      const a = DATA.audit || {};
      const q = a.quality || {};
      const b = a.balance || {};
      const c = a.counts || {};
      const k = a.wasmKernel || {};
      const rows = [
        ['Quality Verdict', q.verdict || 'N/A', q.code || '', q.reason || ''],
        ['Null Density', String(a.nullBps ?? 0) + ' bps', String(c.nullCells ?? 0) + ' null cells', 'Exact cross-multiplied Idris2 invariant'],
        ['Schema Type Mismatches', String(c.typeMismatchCells ?? 0), 'Typed columns', 'Majority number/boolean consistency'],
        ['PII Findings', String(q.pii_total ?? 0), 'SSN=' + (c.ssnHits ?? 0) + ' EIN=' + (c.einHits ?? 0) + ' LuhnCC=' + (c.ccLuhnHits ?? 0), 'Air-gapped local scanner'],
        ['Secret Key Leaks', String(c.secretKeyHits ?? 0), 'AWS/Bearer/JWT/API keys', 'Zero network calls'],
        ['Financial Balance', b.status || 'NOT_APPLICABLE', 'DC diff=' + (b.dc_diff_cents ?? 0) + 'c · BS diff=' + (b.bs_diff_cents ?? 0) + 'c', b.reason || 'Exact-cent Int64 accounting'],
        ['Wasm64 Kernel', '0 imports · ' + String(k.sizeBytes ?? 0) + ' B', String(k.sha256 || '').slice(0, 16), 'QTT 0-erased %default total Idris2']
      ];
      renderTable(['Check', 'Status', 'Metrics', 'Detail'], rows, false);
    } else {
      const pre = document.createElement('pre');
      pre.style.padding = '10px';
      pre.textContent = JSON.stringify(DATA.meta || {}, null, 2);
      stage.appendChild(pre);
    }
  }

  filterInput.addEventListener('input', () => applyFilter(filterInput.value));
  document.getElementById('prevBtn').addEventListener('click', () => { if (page > 0) { page -= 1; render(); } });
  document.getElementById('nextBtn').addEventListener('click', () => { if ((page + 1) * pageSize < filtered.length) { page += 1; render(); } });
  document.getElementById('tabData').addEventListener('click', () => { activeTab = 'data'; render(); });
  document.getElementById('tabStats').addEventListener('click', () => { activeTab = 'stats'; render(); });
  document.getElementById('tabAudit').addEventListener('click', () => { activeTab = 'audit'; render(); });
  document.getElementById('tabSchema').addEventListener('click', () => { activeTab = 'schema'; render(); });
  document.getElementById('exportCsvBtn').addEventListener('click', () => vscode && vscode.postMessage({ type: 'export', format: 'csv', filter: filterInput.value }));
  document.getElementById('exportJsonlBtn').addEventListener('click', () => vscode && vscode.postMessage({ type: 'export', format: 'jsonl', filter: filterInput.value }));
  document.getElementById('exportMdBtn').addEventListener('click', () => vscode && vscode.postMessage({ type: 'export', format: 'markdown', filter: filterInput.value }));
  document.getElementById('proActionBtn').addEventListener('click', () => vscode && vscode.postMessage({ type: 'proAction' }));
  document.getElementById('activateLink').addEventListener('click', (e) => { e.preventDefault(); vscode && vscode.postMessage({ type: 'activateLicense' }); });
  document.getElementById('proLink').addEventListener('click', (e) => { e.preventDefault(); vscode && vscode.postMessage({ type: 'openExternal', url: 'https://verify.neuramance.com/go/pass' }); });
  render();
})();
</script>
</body>
</html>`;
}

module.exports = {
  buildWebviewHtml,
  escapeHtml,
};
