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
const {
  CHECKOUT_URLS,
  evaluateProAccess,
  readStoredLicenseKey,
  promptActivateLicense,
  promptUpgradeOrActivate
} = require('./entitlement');
const {
  runSqlLikeTransform,
  diffTables,
  formatDiffMarkdown
} = require('./pro_transform');

const ALLOWED_EXTERNAL_URLS = new Set([
  'https://verify.neuramance.com/#pricing',
  'https://verify.neuramance.com/go/pass',
  'https://verify.neuramance.com/go/all-access',
  'https://verify.neuramance.com/go/pro',
  'https://verify.neuramance.com/go/team',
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
  const statusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 88);
  statusBar.command = 'neuramanceTableViewer.openUpgrade';
  statusBar.text = '$(table) Table Viewer · Pro ($19)';
  statusBar.tooltip = 'Neuramance Table Viewer — Click to unlock Pro SQL Transform, PII Redaction & Multi-Table Diff ($19 All-Access Pass)';
  statusBar.show();
  context.subscriptions.push(statusBar);

  function getSettings() {
    const cfg = vscode.workspace.getConfiguration('neuramanceTableViewer');
    return {
      maxPreviewRows: Math.max(50, Math.min(50000, Number(cfg.get('maxPreviewRows', 5000)))),
      defaultPageSize: Math.max(25, Math.min(1000, Number(cfg.get('defaultPageSize', 100)))),
      licenseKey: String(cfg.get('licenseKey', '') || '').trim(),
    };
  }

  async function resolveLicense() {
    const settings = getSettings();
    const rawKey = await readStoredLicenseKey(context, settings.licenseKey);
    const status = evaluateProAccess(rawKey, { serviceCode: 1 });
    if (status.active) {
      statusBar.command = 'neuramanceTableViewer.sqlTransformAndDiff';
      statusBar.text = `$(verified) Table Viewer ${status.tier.toUpperCase()}`;
    } else {
      statusBar.command = 'neuramanceTableViewer.openUpgrade';
      statusBar.text = '$(table) Table Viewer · Pro ($19)';
    }
    return { settings, status };
  }

  async function runActivateLicense() {
    const status = await promptActivateLicense(vscode, context, { serviceCode: 1 });
    if (status) {
      await resolveLicense();
    }
    return status;
  }

  async function runOpenUpgrade(featureLabel) {
    return promptUpgradeOrActivate(vscode, context, {
      serviceCode: 1,
      featureLabel,
      upgradeUrl: CHECKOUT_URLS.allAccessStripe,
      onActivated: async () => {
        await resolveLicense();
      }
    });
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
    async resolveCustomEditor(document, webviewPanel) {
      webviewPanel.webview.options = { enableScripts: true };
      const { settings, status } = await resolveLicense();
      const rowCap = status.active ? Math.max(settings.maxPreviewRows, 250000) : settings.maxPreviewRows;
      const table = loadTableFile(document.uri.fsPath, rowCap);
      webviewPanel.webview.html = buildWebviewHtml(table.fileName, {
        ...table,
        pageSize: settings.defaultPageSize,
        proActive: status.active,
        proTier: status.tier
      });
      webviewPanel.webview.onDidReceiveMessage(async (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'export') {
          await handleExport(table, msg.format, msg.filter || '');
        } else if (msg.type === 'openExternal' && ALLOWED_EXTERNAL_URLS.has(msg.url)) {
          await vscode.env.openExternal(vscode.Uri.parse(msg.url));
        } else if (msg.type === 'activateLicense') {
          await runActivateLicense();
        } else if (msg.type === 'proAction') {
          await vscode.commands.executeCommand('neuramanceTableViewer.sqlTransformAndDiff', document.uri);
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
    }),
    vscode.commands.registerCommand('neuramanceTableViewer.sqlTransformAndDiff', async (uri) => {
      const { status } = await resolveLicense();
      if (!status.active) {
        await runOpenUpgrade('Large-File SQL Filter, PII-Redacted Clean Transform & Multi-Table Diff');
        return;
      }
      const mode = await vscode.window.showQuickPick(
        [
          { label: 'SQL-Filter + PII-Redact Clean Export (CSV / JSONL)', action: 'transform' },
          { label: 'Multi-Table Schema, Row & Balance Diff Export (Markdown + JSON)', action: 'diff' }
        ],
        { placeHolder: 'Select Neuramance Table Viewer Pro operation' }
      );
      if (!mode) {
        return;
      }
      if (mode.action === 'transform') {
        const target = uri || (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri);
        if (!target) {
          vscode.window.showWarningMessage('Open a Parquet, CSV, TSV, JSONL, or XLSX file first.');
          return;
        }
        const query = await vscode.window.showInputBox({
          prompt: 'Enter SQL-like transform (e.g. SELECT * WHERE amount > 100 ORDER BY amount DESC LIMIT 1000)',
          value: 'SELECT *',
          ignoreFocusOut: true
        });
        if (query === undefined) {
          return;
        }
        const table = loadTableFile(target.fsPath, 250000);
        const transformed = runSqlLikeTransform(table.columns, table.rows, query, {
          redactPii: true,
          dedupe: true,
          trimNullRows: true
        });
        const outPath = `${target.fsPath}.clean.csv`;
        fs.writeFileSync(outPath, exportToCsv(transformed.columns, transformed.rows), 'utf-8');
        vscode.window.showInformationMessage(
          `Table Pro exported ${transformed.rowCount} PII-redacted rows to ${path.basename(outPath)} (Wasm64 ${transformed.audit.quality.verdict}, receipt ${transformed.receiptSha256.slice(0, 12)}).`
        );
        return;
      }
      const basePick = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Select Baseline Table' });
      if (!basePick || basePick.length === 0) return;
      const headPick = await vscode.window.showOpenDialog({ canSelectMany: false, openLabel: 'Select Target Table' });
      if (!headPick || headPick.length === 0) return;
      const baseTable = loadTableFile(basePick[0].fsPath, 250000);
      const headTable = loadTableFile(headPick[0].fsPath, 250000);
      const diff = diffTables(baseTable, headTable);
      const outDir = vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || path.dirname(headPick[0].fsPath);
      const mdPath = path.join(outDir, 'table-diff-report.md');
      fs.writeFileSync(mdPath, formatDiffMarkdown(diff, status), 'utf-8');
      vscode.window.showInformationMessage(
        `Table Pro Diff exported ${path.basename(mdPath)} (+${diff.summary.addedRowCount}/-${diff.summary.removedRowCount}/~${diff.summary.modifiedRowCount} rows).`
      );
    }),
    vscode.commands.registerCommand('neuramanceTableViewer.activateLicense', runActivateLicense),
    vscode.commands.registerCommand('neuramanceTableViewer.openUpgrade', () => runOpenUpgrade())
  );
  void resolveLicense();
}

function deactivate() {}

module.exports = {
  activate,
  deactivate,
  loadTableFile,
  ALLOWED_EXTERNAL_URLS,
};
