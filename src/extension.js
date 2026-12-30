'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { parseParquetBuffer } = require('./parquet_parser');
const {
  exportToCsv,
  exportToJsonl,
  exportToMarkdown,
  filterRows,
  parseDelimited,
  parseJsonl,
  parseXlsxBuffer,
  profileColumns,
} = require('./tabular_parsers');
const { buildWebviewHtml } = require('./webview_html');
const { auditTable } = require('./wasm_kernel');

const ALLOWED_EXTERNAL_URLS = new Set([
  'https://verify.neuramance.com/#pricing',
  'https://buy.stripe.com/fZueVcgVJ0R78ms6SIeUU0h',
]);

function loadTableFile(filePath, maxRows = 5000) {
  const ext = path.extname(filePath).toLowerCase();
  const buf = fs.readFileSync(filePath);
  let table;
  if (ext === '.parquet') {
    table = parseParquetBuffer(buf, maxRows);
  } else if (ext === '.xlsx') {
    table = parseXlsxBuffer(buf, maxRows);
  } else if (ext === '.jsonl' || ext === '.ndjson') {
    table = parseJsonl(buf.toString('utf-8'), maxRows);
  } else if (ext === '.tsv') {
    table = parseDelimited(buf.toString('utf-8'), maxRows, '\t');
  } else {
    table = parseDelimited(buf.toString('utf-8'), maxRows, null);
  }
  const stats = profileColumns(table.columns, table.rows);
  return {
    ...table,
    fileName: path.basename(filePath),
    fileBytes: buf.length,
    stats,
    audit: auditTable(table.columns, table.rows),
  };
}

function activate(context) {
  const vscode = require('vscode');

  function getSettings() {
    const cfg = vscode.workspace.getConfiguration('neuramanceTableViewer');
    return {
      maxPreviewRows: Math.max(50, Math.min(50000, Number(cfg.get('maxPreviewRows', 5000)))),
      defaultPageSize: Math.max(25, Math.min(1000, Number(cfg.get('defaultPageSize', 100)))),
    };
  }

  async function handleExport(table, format, filterExpr) {
    const rows = filterRows(table.columns, table.rows, filterExpr);
    if (format === 'markdown') {
      await vscode.env.clipboard.writeText(exportToMarkdown(table.columns, rows));
      vscode.window.showInformationMessage(`Copied ${Math.min(rows.length, 200)} rows as Markdown.`);
      return;
    }
    const ext = format === 'jsonl' ? 'jsonl' : 'csv';
    const content = format === 'jsonl' ? exportToJsonl(table.columns, rows) : exportToCsv(table.columns, rows);
    const dest = await vscode.window.showSaveDialog({
      defaultUri: vscode.Uri.file(`${table.fileName}.${ext}`),
      filters: { [ext.toUpperCase()]: [ext] },
    });
    if (dest) {
      fs.writeFileSync(dest.fsPath, content, 'utf-8');
      vscode.window.showInformationMessage(`Exported ${rows.length} rows to ${path.basename(dest.fsPath)}.`);
    }
  }

  const provider = {
    openCustomDocument(uri) {
      return { uri, dispose() {} };
    },
    resolveCustomEditor(document, webviewPanel) {
      webviewPanel.webview.options = { enableScripts: true };
      const { maxPreviewRows, defaultPageSize } = getSettings();
      const table = loadTableFile(document.uri.fsPath, maxPreviewRows);
      webviewPanel.webview.html = buildWebviewHtml(table.fileName, { ...table, pageSize: defaultPageSize });
      webviewPanel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'export') {
          await handleExport(table, msg.format, msg.filter || '');
        } else if (msg.type === 'openExternal' && ALLOWED_EXTERNAL_URLS.has(msg.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        }
      });
    },
  };

  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('neuramanceTableViewer.grid', provider, {
      supportsMultipleEditorsPerDocument: false,
    }),
    vscode.commands.registerCommand('neuramanceTableViewer.openTable', async (uri) => {
      const target = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
      if (!target) {
        vscode.window.showWarningMessage('Open a Parquet, CSV, TSV, JSONL, or XLSX file first.');
        return;
      }
      await vscode.commands.executeCommand('vscode.openWith', target, 'neuramanceTableViewer.grid');
    }),
    vscode.commands.registerCommand('neuramanceTableViewer.exportCsv', async (uri) => {
      const target = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
      if (!target) return;
      const { maxPreviewRows } = getSettings();
      await handleExport(loadTableFile(target.fsPath, maxPreviewRows), 'csv', '');
    }),
    vscode.commands.registerCommand('neuramanceTableViewer.exportJsonl', async (uri) => {
      const target = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
      if (!target) return;
      const { maxPreviewRows } = getSettings();
      await handleExport(loadTableFile(target.fsPath, maxPreviewRows), 'jsonl', '');
    })
  );
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  loadTableFile,
  ALLOWED_EXTERNAL_URLS,
};
