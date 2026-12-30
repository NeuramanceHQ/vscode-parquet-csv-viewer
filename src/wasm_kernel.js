"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_WASM_PATH = path.resolve(__dirname, "..", "wasm", "table_audit_kernel.wasm");

const SSN_RE = /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/;
const EIN_RE = /\b(?:0[1-6]|1[0-6]|2[0-7]|3[0-9]|4[0-8]|5[0-9]|6[0-8]|7[1-7]|8[0-8]|9[0-589])-\d{7}\b/;
const CARD_CANDIDATE_RE = /(?<!\d)(?:\d[ -]?){13,19}(?!\d)/g;
const SECRET_RE = new RegExp(
  "(?:AKIA|ASIA)[0-9A-Z]{16}" +
  "|Bearer\\s+[A-Za-z0-9._-]{20,}" +
  "|eyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}" +
  "|(?:[srp]k)_(?:live|test)_[A-Za-z0-9]{16,}" +
  "|gh[pousr]_[A-Za-z0-9]{20,}"
);

function passesLuhn(rawDigits) {
  const digits = String(rawDigits || "").replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) {
    return false;
  }
  if (/^(\d)\1+$/.test(digits)) {
    return false;
  }
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) {
        n -= 9;
      }
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function hasLuhnCard(text) {
  const matches = String(text || "").match(CARD_CANDIDATE_RE);
  if (!matches) {
    return false;
  }
  for (const m of matches) {
    if (passesLuhn(m)) {
      return true;
    }
  }
  return false;
}

function parseExactCents(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) {
    return 0n;
  }
  let neg = false;
  let s = trimmed;
  if (s.startsWith("(") && s.endsWith(")")) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  s = s.replace(/[$,\s]/g, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith("+")) {
    s = s.slice(1);
  }
  const m = s.match(/^(\d+)(?:\.(\d+))?$/);
  if (!m) {
    return null;
  }
  const whole = BigInt(m[1]);
  const fracRaw = (m[2] || "").slice(0, 2).padEnd(2, "0");
  const cents = whole * 100n + BigInt(fracRaw);
  return neg ? -cents : cents;
}

function normalizeHeader(name) {
  return String(name || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
}

function matchFinancialRole(norm) {
  if (norm === "debit" || norm === "debits" || norm === "debit_amount" || norm === "debit_cents") {
    return "debit";
  }
  if (norm === "credit" || norm === "credits" || norm === "credit_amount" || norm === "credit_cents") {
    return "credit";
  }
  if (norm === "asset" || norm === "assets" || norm === "total_assets") {
    return "assets";
  }
  if (norm === "liability" || norm === "liabilities" || norm === "total_liabilities") {
    return "liabilities";
  }
  if (norm === "equity" || norm === "total_equity" || norm === "owners_equity" || norm === "net_equity") {
    return "equity";
  }
  return null;
}

class TableAuditWasmKernel {
  constructor(wasmPath = DEFAULT_WASM_PATH) {
    const bytes = fs.readFileSync(wasmPath);
    this.wasmPath = wasmPath;
    this.sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    this.sizeBytes = bytes.length;
    const mod = new WebAssembly.Module(bytes);
    const imports = WebAssembly.Module.imports(mod);
    if (imports.length !== 0) {
      throw new Error(`Expected 0 Wasm imports, got ${imports.length}`);
    }
    this.importCount = imports.length;
    const sections = WebAssembly.Module.customSections(mod, "idris2ts");
    if (sections.length !== 1) {
      throw new Error(`Expected 1 idris2ts section, got ${sections.length}`);
    }
    this.idrcSectionBytes = sections[0].byteLength;
    this.exports = new WebAssembly.Instance(mod).exports;
    this.utf8 = new TextDecoder("utf-8", { fatal: true });
  }

  invokeRaw(methodId, payload) {
    const handle = this.exports.begin(methodId, BigInt(payload.length));
    if (handle < 0) {
      throw new Error(`Wasm begin failed: ${handle}`);
    }
    const inputPtr = this.exports.input(handle);
    new Uint8Array(this.exports.memory.buffer, Number(inputPtr), payload.length).set(payload);
    const rc = this.exports.run(handle);
    if (rc !== 0) {
      this.exports.end(handle);
      throw new Error(`Wasm run failed: ${rc}`);
    }
    const outputPtr = this.exports.output(handle);
    const outputLen = this.exports.length(handle);
    const raw = new Uint8Array(this.exports.memory.buffer, Number(outputPtr), Number(outputLen)).slice();
    this.exports.end(handle);
    const strLen = new DataView(raw.buffer, raw.byteOffset, raw.byteLength).getUint32(0, true);
    return JSON.parse(this.utf8.decode(raw.subarray(4, 4 + strLen)));
  }

  auditTableQuality(metrics) {
    const vals = [
      metrics.totalRows || 0,
      metrics.totalCols || 0,
      metrics.nullCells || 0,
      metrics.maxNullBps ?? 5000,
      metrics.typeMismatchCells || 0,
      metrics.ssnHits || 0,
      metrics.einHits || 0,
      metrics.ccLuhnHits || 0,
      metrics.secretKeyHits || 0,
      metrics.maxPiiFindings ?? 0
    ];
    const buf = new ArrayBuffer(vals.length * 4);
    const view = new DataView(buf);
    for (let i = 0; i < vals.length; i += 1) {
      view.setUint32(i * 4, vals[i] >>> 0, true);
    }
    return this.invokeRaw(0, new Uint8Array(buf));
  }

  verifyFinancialBalance(fin) {
    const vals = [
      BigInt(fin.debitCents ?? 0n),
      BigInt(fin.creditCents ?? 0n),
      BigInt(fin.assetCents ?? 0n),
      BigInt(fin.liabilityCents ?? 0n),
      BigInt(fin.equityCents ?? 0n),
      fin.hasDebitCredit ? 1n : 0n,
      fin.hasBalanceSheet ? 1n : 0n,
      BigInt(fin.toleranceCents ?? 0n)
    ];
    const buf = new ArrayBuffer(vals.length * 8);
    const view = new DataView(buf);
    for (let i = 0; i < vals.length; i += 1) {
      view.setBigInt64(i * 8, vals[i], true);
    }
    return this.invokeRaw(1, new Uint8Array(buf));
  }

  memoryPages() {
    return Number(this.exports.memory.grow(0n));
  }

  metadata() {
    return {
      sha256: this.sha256,
      sizeBytes: this.sizeBytes,
      importCount: this.importCount,
      idrcSectionBytes: this.idrcSectionBytes
    };
  }
}

let sharedKernel = null;

function getSharedKernel() {
  if (!sharedKernel) {
    sharedKernel = new TableAuditWasmKernel();
  }
  return sharedKernel;
}

function classifyCellType(val) {
  if (val === "true" || val === "false") {
    return "boolean";
  }
  if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(val)) {
    return "number";
  }
  return "string";
}

function auditTable(columns, rows, opts = {}) {
  const kernel = opts.kernel || getSharedKernel();
  const cols = Array.isArray(columns) ? columns : [];
  const dataRows = Array.isArray(rows) ? rows : [];
  const numCols = cols.length;
  const numRows = dataRows.length;

  let nullCells = 0;
  let ssnHits = 0;
  let einHits = 0;
  let ccLuhnHits = 0;
  let secretKeyHits = 0;

  const colTypeCounts = cols.map(() => ({ number: 0, boolean: 0, string: 0 }));
  const roleIndices = { debit: -1, credit: -1, assets: -1, liabilities: -1, equity: -1 };
  const roleInCents = { debit: false, credit: false, assets: false, liabilities: false, equity: false };

  cols.forEach((colName, idx) => {
    const norm = normalizeHeader(colName);
    const role = matchFinancialRole(norm);
    if (role && roleIndices[role] === -1) {
      roleIndices[role] = idx;
      roleInCents[role] = norm.endsWith("_cents");
    }
  });

  const totals = { debit: 0n, credit: 0n, assets: 0n, liabilities: 0n, equity: 0n };
  const roleSeen = { debit: false, credit: false, assets: false, liabilities: false, equity: false };

  for (let r = 0; r < numRows; r += 1) {
    const row = dataRows[r] || [];
    for (let c = 0; c < numCols; c += 1) {
      const cell = String(row[c] ?? "").trim();
      if (cell === "") {
        nullCells += 1;
        continue;
      }
      const kind = classifyCellType(cell);
      colTypeCounts[c][kind] += 1;

      if (SECRET_RE.test(cell)) {
        secretKeyHits += 1;
      }
      if (SSN_RE.test(cell)) {
        ssnHits += 1;
      } else if (EIN_RE.test(cell)) {
        einHits += 1;
      }
      if (hasLuhnCard(cell)) {
        ccLuhnHits += 1;
      }
    }

    for (const role of Object.keys(roleIndices)) {
      const idx = roleIndices[role];
      if (idx === -1) {
        continue;
      }
      const rawVal = String(row[idx] ?? "").trim();
      if (!rawVal) {
        continue;
      }
      if (roleInCents[role] && /^-?\d+$/.test(rawVal)) {
        totals[role] += BigInt(rawVal);
        roleSeen[role] = true;
      } else {
        const parsed = parseExactCents(rawVal);
        if (parsed !== null) {
          totals[role] += parsed;
          roleSeen[role] = true;
        }
      }
    }
  }

  let typeMismatchCells = 0;
  for (let c = 0; c < numCols; c += 1) {
    const counts = colTypeCounts[c];
    const nonNull = counts.number + counts.boolean + counts.string;
    if (nonNull < 2) {
      continue;
    }
    if (counts.number * 10 >= nonNull * 7 && counts.number < nonNull) {
      typeMismatchCells += nonNull - counts.number;
    } else if (counts.boolean * 10 >= nonNull * 7 && counts.boolean < nonNull) {
      typeMismatchCells += nonNull - counts.boolean;
    }
  }

  const totalCells = numRows * numCols;
  const nullBps = totalCells > 0 ? Math.floor((nullCells * 10000) / totalCells) : 0;

  const quality = kernel.auditTableQuality({
    totalRows: numRows,
    totalCols: numCols,
    nullCells,
    maxNullBps: opts.maxNullBps ?? 5000,
    typeMismatchCells,
    ssnHits,
    einHits,
    ccLuhnHits,
    secretKeyHits,
    maxPiiFindings: opts.maxPiiFindings ?? 0
  });

  const hasDebitCredit = roleIndices.debit !== -1 && roleIndices.credit !== -1 && (roleSeen.debit || roleSeen.credit);
  const hasBalanceSheet =
    roleIndices.assets !== -1 &&
    roleIndices.liabilities !== -1 &&
    roleIndices.equity !== -1 &&
    (roleSeen.assets || roleSeen.liabilities || roleSeen.equity);

  const balance = kernel.verifyFinancialBalance({
    debitCents: totals.debit,
    creditCents: totals.credit,
    assetCents: totals.assets,
    liabilityCents: totals.liabilities,
    equityCents: totals.equity,
    hasDebitCredit,
    hasBalanceSheet,
    toleranceCents: opts.toleranceCents ?? 0
  });

  return {
    quality,
    balance,
    nullBps,
    counts: {
      totalRows: numRows,
      totalCols: numCols,
      nullCells,
      typeMismatchCells,
      ssnHits,
      einHits,
      ccLuhnHits,
      secretKeyHits
    },
    financialTotalsCents: {
      debit: totals.debit.toString(),
      credit: totals.credit.toString(),
      assets: totals.assets.toString(),
      liabilities: totals.liabilities.toString(),
      equity: totals.equity.toString()
    },
    wasmKernel: kernel.metadata()
  };
}

module.exports = {
  DEFAULT_WASM_PATH,
  passesLuhn,
  parseExactCents,
  TableAuditWasmKernel,
  getSharedKernel,
  auditTable
};
