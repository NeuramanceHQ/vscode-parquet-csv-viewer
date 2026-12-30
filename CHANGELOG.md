# Changelog

## 1.1.0 — 2026-12-30
- Recompiled `wasm/table_audit_kernel.wasm` (`30,896 B`, `0` imports) on `idris-llvm 0f9835ed`.
- Bundled offline `0`-import Wasm64 entitlement kernel (`wasm/entitlement_kernel.wasm`, `34,092 B`) supporting unified Neuramance Stripe/Whop keys, offline signed tokens, and one-step Stripe checkout claim.
- Added Pro workflow `Neuramance Table: SQL-Filter, PII-Redact Clean Transform & Multi-Table Diff (Pro)` supporting 250k-row SQL-like projection/filtering/sorting, deterministic SSN/EIN/Luhn-card/secret redaction + deduplication with SHA-256 receipts, and multi-table schema/row/balance Markdown diff reports.
- Added `Activate Pro License Key` and `Unlock Pro ($19 All-Access Pass)` commands plus webview toolbar actions while keeping strict nonce CSP and zero `innerHTML`.

## 1.0.0 — 2026-12-28
- Initial zero-login, zero-nag, zero-npm-dependency release.
- Native offline parsers for Apache Parquet (Thrift Compact footer + schema/stats + UNCOMPRESSED/GZIP data pages), RFC 4180 CSV/TSV, JSONL/NDJSON, and XLSX.
- Interactive VS Code custom editor with column sorting, expression filtering (`col > 100`, `col == "foo"`, substring search), column summary statistics, and 1-click CSV/JSONL/Markdown export.
