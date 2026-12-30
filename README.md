# Zero-Login Parquet, CSV, TSV, JSONL & XLSX Table Viewer

Fast, 100% local tabular data viewer for **VS Code, Cursor, Windsurf, and VSCodium** — built with **zero login screens, zero nag banners, zero telemetry, and zero npm runtime dependencies**.

## Supported Formats

| Format | Capabilities |
|---|---|
| **Apache Parquet (`.parquet`)** | Native binary Thrift Compact Protocol footer parser (exact schema, physical/logical types, row-group metadata, compression codecs, total rows) + native row decoding for `UNCOMPRESSED` and `GZIP` PLAIN pages without external Python/Java runtimes |
| **CSV & TSV (`.csv`, `.tsv`)** | Full RFC 4180 quoted-field & multiline parser with automatic delimiter detection (`,`, `\t`, `;`, `|`) |
| **JSONL / NDJSON (`.jsonl`, `.ndjson`)** | Streaming line-delimited JSON parser with automatic column union and nested object serialization |
| **Excel (`.xlsx`)** | Native zero-dep ZIP/XML workbook parser reading sheet names, shared strings, numbers, dates, and cells |

## Features
- **Instant Local Filtering:** Filter rows by substring or column expressions (`price > 25`, `status == "paid"`, `score >= 90`, `name ~= "acme"`).
- **Column Profiling:** Instant per-column non-null count, null %, distinct count, inferred type, and numeric min/max/mean.
- **1-Click Export:** Export filtered views directly to CSV, JSONL, or GitHub-flavored Markdown tables.
- **Strict Security:** Zero network calls on file open, strict Webview Content Security Policy (`default-src 'none'`), and zero `innerHTML` template injection.
- **Air-Gapped 0-Import Wasm64 Table Audit Kernel:** Bundles a `%default total` QTT `0`-erased Idris 2 / LLVM Wasm64 kernel (`wasm/table_audit_kernel.wasm`, `0` host imports) verifying PII/secret-key hygiene (SSN, EIN, Luhn-validated cards, AWS/Bearer/JWT keys), exact cross-multiplied null-density & schema-type invariants, and exact-cent integer financial column balance (`Debit = Credit` & `Assets = Liabilities + Equity`) directly inside the `Audit (Wasm64)` tab.

## Optional Compliance & Bulk Data Verification
Need deterministic compliance verification (GAAP, HHS OIG LEIE, OFAC/BIS CSV roster screening, or ADA Title II PDF/UA)? Visit **[verify.neuramance.com](https://verify.neuramance.com/#pricing)** or unlock the optional **[$19 Instant Pass](https://buy.stripe.com/fZueVcgVJ0R78ms6SIeUU0h)**.

## Free Pass & $19 9-in-1 Unified All-Access Pass

- **Live Browser Wasm64 Playground (Free, Zero Login):** [verify.neuramance.com/#wasm-playground](https://verify.neuramance.com/#wasm-playground)
- **$0 Free Pass (Instant Keyless/API Onboarding):** [edgetape.neuramance.com/go/free](https://edgetape.neuramance.com/go/free)
- **$19 9-in-1 Unified All-Access 30-Day Pass (One-Time, Zero Auto-Renewal — 1 Key Unlocks All 9 Live APIs & MCP Servers):** [verify.neuramance.com/go/all-access](https://verify.neuramance.com/go/all-access) (`EdgeTape`, `FilingPulse`, `InsiderTape`, `Verify`, `AccessTag`, `TaxPacket`, `E-Rate`, `BuildoutPulse`, `DirectATS`)
- **All Neuramance Trading, Compliance & Developer Tools (50% Affiliate Program on Whop):** [whop.com/neuramance/](https://whop.com/neuramance/)
