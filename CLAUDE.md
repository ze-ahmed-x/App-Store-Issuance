# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Ration Depot is an offline weigh-and-print app for Windows PCs and Android tablets (Tauri 2, React 19, TypeScript, Rust). It reads a scale, prints a barcode label per weighment, and stores every record in flat files on the device. It never uses the internet.

## Commands

Needs Node 22+, pnpm 10 and Rust. Run from the repo root unless noted.

```sh
pnpm install
pnpm dev                  # UI in a browser at http://localhost:1420, sample data, nothing kept (?perDay=300 for more rows)
pnpm app                  # the real desktop app (tauri dev)
pnpm typecheck            # all packages; there is no linter
pnpm test                 # vitest, packages/core only
pnpm bench                # History timings on a 12-month data set
pnpm simulate             # pretend network scale (port 4001) and printer (port 9100); jobs are saved in ./printed

# One test file / one test by name
pnpm --filter @depot/core exec vitest run test/jsonl.test.ts
pnpm --filter @depot/core exec vitest run -t "folds a line"

# Rust tests. The crate embeds the built page, so build the UI once first.
pnpm --filter @depot/ui build
cd apps/ui/src-tauri && cargo test
cargo test label_numbers  # one Rust test by name

pnpm build:windows        # NSIS installer, needs a Windows PC with VS C++ Build Tools
pnpm build:android        # unsigned release APK; see README for SDK setup, android:init and signing
```

CI (`.github/workflows/build.yml`) runs typecheck, core tests, the UI build, then `cargo test`, before building the installer and APK. There are no UI tests.

## Architecture

- `packages/core` (`@depot/core`): all rules, with no device access: parsing, filters, totals, Excel/CSV writers, label rendering, scale formats, the archive rule. Consumed as TypeScript source, with no build step.
- `apps/ui/src`: React screens. Everything device-related goes through the `Platform` interface in `platform/types.ts`.
- `apps/ui/src-tauri/src`: `store.rs` (files, no Tauri knowledge), `archive.rs` (backup and removal), `links.rs` (raw bytes to and from scale and printer), `lib.rs` (Tauri commands). Rust moves bytes; what scale and printer bytes mean is decided in core.

**Platform.** `main.tsx` picks `platform/tauri.ts` or `platform/browser.ts` (an in-memory stand-in). These are the only files that know where they run. A new device capability needs the `Platform` interface, both implementations, and a command in `lib.rs` registered in `generate_handler!`.

**History data flow.** `HistoryScreen` → `HistoryClient` (main thread: loads only the month files in range, caches them by size and modified time, runs queries one at a time) → `engine/host.ts` (RPC to a web worker, falling back to in-page where workers fail) → `engine/protocol.ts` → core `HistoryEngine`. Export files are also built in the worker. A new engine call must be added to `EngineCalls` and `createEngine` in `protocol.ts` and to `NAMES` in `host.ts`.

**Weigh flow.** A weight typed by hand replaces the scale reading while the field is filled in; there is no scale in practice mode. Otherwise `useScale` turns scale frames into a `LiveWeight` using core's `parseScaleFrame` and `StabilityTracker`. `saveAndPrint` in `depot/actions.ts` takes a label number, appends the record as `QUEUED`, prints, then appends a `status` event.

## Data rules

Files live in the app data folder (`%APPDATA%\pk.depot.weighprint\` on Windows) under `live/` or `practice/`: `data/YYYY-MM.jsonl`, `exports_index.json`, `archive_log.json`, `sequence.json`. `config.json` always lives in `live/`, even in practice mode.

- **Month files are append-only.** Print results and reprints are `status` and `reprint` event lines, written to the month file of the original record (found by `record_ts`) and folded in by `parseMonth`. Never rewrite existing lines; only practice sample data may replace a whole month.
- **Hand-typed weights** are stored with `scale_raw: "MANUAL"` (`MANUAL_WEIGHT`) and a null `scale_timestamp`. Issues without an organization have empty `org_id` and `org_name`; in filters an empty `orgId` means "no organization" and `null` means all.
- **Organization and item IDs are typed by staff** to match the app that reads the barcodes; never generate them. Practice mode has its own lists (`practiceOrgs`, `practiceItems`); read either pair through `orgsOf`/`itemsOf`.
- **Save before printing.** A crash or a failed status write must leave a row `QUEUED`, never lose it.
- **Damage is expected.** `parseMonth` skips, counts and reports bad lines and never throws on them. `append_line` starts a new line if the file ends mid-record. JSON documents are replaced through a temp file and rename; those written by `write_doc` also keep a `.bak`.
- **Row identity is `label_seq` + `timestamp`** (`rowKey`), because a counter could have been reset. `next_label_seq` also scans the newest records in case `sequence.json` was lost.
- **Export state comes from `exports_index.json`**, with the record's own `exported_batch` as a fallback. Labels are stored as runs. A batch is recorded only after an Excel file is completely written; CSV never changes export state.
- **Reprints go through `reprintJob`**: original number, time and barcode, plus a REPRINT marker.
- **The archive rule exists twice**, in core (`archiveState`, `isArchivable`) and in `archive.rs`, which rechecks it before deleting. Change both together. A month is removable only when it is wholly older than 12 months and a verified backup has the same SHA-256.
- **Dates are local wall-clock strings with an offset.** Get a record's day or month with `localDateOf`, never by converting to UTC.
- **Add weights in integer grams**, not floating-point kg.

## Constraints that are easy to miss

- Relative imports include the `.ts`/`.tsx` extension. `pnpm bench` runs core through Node's type stripping, so core cannot use enums, parameter properties or other syntax that needs compiling.
- The UI targets Chrome 90 / Safari 15, because offline tablets keep the web view they shipped with. Avoid newer CSS and browser APIs.
- The CSP in `tauri.conf.json` blocks remote resources; fonts and other assets must be bundled.
- Bytes going from the page to Rust are sent as base64, because Android web views cannot send raw bytes to native code. Android save destinations are opaque `content://` URIs, not paths.
- Serial ports, installed Windows printers and the single-instance plugin are compiled out on Android; tablets use the network only.
- Commands that write to the store take the `files` mutex in `lib.rs`, so a backup never copies a file mid-append.
- User-facing text, including error messages, is written in plain words for depot staff.
