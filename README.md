# Zero-Login Parquet, CSV, TSV, JSONL & XLSX Table Viewer

Fast, 100% local tabular data viewer for **VS Code, Cursor, Windsurf, and VSCodium** — built with **zero login screens, zero nag banners, zero telemetry, and zero npm runtime dependencies**.

Powered by bundled **`0`-import `%default total` Idris 2 Wasm64 formal kernels** (`wasm/table_audit_kernel.wasm`, `30,896 B` + `wasm/entitlement_kernel.wasm`, `34,092 B`, compiled with `idris-llvm 0f9835ed`).

## Supported Formats

| Format | Capabilities |
|---|---|
| **Apache Parquet (`.parquet`)** | Native binary Thrift Compact Protocol footer parser (exact schema, physical/logical types, row-group metadata, compression codecs, total rows) + native row decoding for `UNCOMPRESSED` and `GZIP` PLAIN pages without external Python/Java runtimes |
| **CSV & TSV (`.csv`, `.tsv`)** | Full RFC 4180 quoted-field & multiline parser with automatic delimiter detection (`,`, `\t`, `;`, `|`) |
| **JSONL / NDJSON (`.jsonl`, `.ndjson`)** | Streaming line-delimited JSON parser with automatic column union and nested object serialization |
| **Excel (`.xlsx`)** | Native zero-dep ZIP/XML workbook parser reading sheet names, shared strings, numbers, dates, and cells |

## Free Forever vs Pro Unlock

| Feature | Free Core (Zero Login) | Pro / All-Access Pass ($19) |
|---|---|---|
| Instant local viewer for Parquet, CSV, TSV, JSONL & XLSX | Included | Included |
| Column profiling, sorting, expression filtering & CSV/JSONL/Markdown export | Included | Included |
| Air-gapped `0`-import Wasm64 PII, secret-key & exact-cent GAAP balance audit | Included | Included |
| **Large-File SQL-Like Transform** (`SELECT ... WHERE ... ORDER BY ... LIMIT`) up to 250k rows | — | **Included** |
| **1-Click PII-Redacted & Deduplicated Clean Export** with SHA-256 receipt | — | **Included** |
| **Multi-Table Schema, Row & Financial Balance Diff** (Markdown report export) | — | **Included** |
| **1 Key Unlocks All 5 Neuramance Extensions + 9 Live APIs/MCP Servers** | — | **Included** |

All core viewing, filtering, profiling, Wasm64 auditing, and exporting workflows remain 100% free forever with zero telemetry and zero network calls on file open.

## Instant Pro Activation (Zero Account Required)

1. Get an instant key via **[$19 30-Day All-Access Pass (Stripe, One-Time)](https://verify.neuramance.com/go/pass)**, **[$19 All-Access Pass (Whop)](https://verify.neuramance.com/go/all-access)**, **[$49/mo Pro](https://verify.neuramance.com/go/pro)**, or **[$199/mo Team](https://verify.neuramance.com/go/team)**.
2. Run **`Neuramance Table: Activate Pro License Key`** from the Command Palette and paste your `nv_live_...`, `nm_...`, `mem_...`, offline `nm1....`, or Stripe `cs_live_...` session ID.
3. Entitlement verification runs 100% locally inside `wasm/entitlement_kernel.wasm` (`0` host imports, `%default total` Idris 2 proof-erased).

## Pricing & Ecosystem

- **$19 30-Day All-Access Pass (Stripe, One-Time):** [verify.neuramance.com/go/pass](https://verify.neuramance.com/go/pass)
- **$19 30-Day All-Access Pass (Whop):** [verify.neuramance.com/go/all-access](https://verify.neuramance.com/go/all-access)
- **$49/mo Pro Plan:** [verify.neuramance.com/go/pro](https://verify.neuramance.com/go/pro)
- **$199/mo Team Plan:** [verify.neuramance.com/go/team](https://verify.neuramance.com/go/team)
- **Live Browser Wasm64 Playground (Free, Zero Login):** [verify.neuramance.com/#wasm-playground](https://verify.neuramance.com/#wasm-playground)
