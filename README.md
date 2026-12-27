# Ration Depot: weigh, print, history

An offline app for Windows PCs and Android tablets. It reads the scale, prints a barcode label for each weighment and keeps every record in plain files on the device. It never uses the internet.

## Try it

- **On this PC, with no hardware:** install it, open Settings, turn on **Practice mode** and press **Fill with 16 months of sample records**. That writes about 144,000 rows, enough to judge History at full size on your own tablet. Practice records have their own folder.
- **In a browser:** `pnpm install`, then `pnpm dev`, and open http://localhost:1420. This uses sample data and keeps nothing.
- **With a pretend scale and printer on the network:** `pnpm simulate`, then in Settings choose Network, port 4001 for the scale and 9100 for the printer.

## Connecting the hardware

| | Windows PC | Android tablet |
|---|---|---|
| Scale | COM port, or network | Network |
| Label printer | Printer installed in Windows (USB), COM port, or network | Network |

A scale with only a serial (RS-232) port reaches a tablet through a serial-to-Wi-Fi or serial-to-Ethernet converter set to "TCP server". A cable or Bluetooth straight into the tablet is not supported.

- **Scale formats:** readable text such as `ST,GS,+ 50.12kg`, Yaohua XK3190 continuous, Mettler Toledo continuous. "Detect" tries all three.
- **Printer languages:** TSPL (TSC, Xprinter, Gprinter), ZPL (Zebra), ESC/POS (receipt printers). Names on labels print in plain English letters only.
- Give every PC and tablet its own **Station ID**. It starts each label number, so two devices never produce the same one.
- "Printed" means the printer accepted the label. Network and COM printers are also asked first whether they are out of labels, open or paused, if they support that. A printer installed in Windows is not asked.

## Building

You need Node 22, pnpm 10 and Rust (rustup.rs).

```sh
pnpm install
pnpm test                 # core unit tests
pnpm bench                # timings on a 12-month data set
cd apps/ui/src-tauri && cargo test    # native tests (run `pnpm --filter @depot/ui build` once first)
```

### Windows

On a Windows PC with the Visual Studio C++ Build Tools:

```sh
pnpm build:windows
```

The installer appears in `apps/ui/src-tauri/target/release/bundle/nsis/`. It includes Microsoft's WebView2, so it also installs on a PC that has never been online. The build itself needs internet once.

### Android tablet

Install Android Studio with the SDK, NDK and command-line tools, and set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`. Then:

```sh
rustup target add aarch64-linux-android armv7-linux-androideabi
pnpm android:init
pnpm --filter @depot/ui tauri icon src-tauri/icon.svg
pnpm android:dev          # runs on a tablet connected by USB
pnpm build:android        # release APK, unsigned
```

A release APK must be signed before a tablet will install it. Make one key and keep it safe:

```sh
keytool -genkeypair -v -keystore depot.jks -alias depot -keyalg RSA -keysize 4096 -validity 10000
```

**Always sign with the same key.** Android refuses an update signed with a different one, and uninstalling the app to get round that deletes its records.

`.github/workflows/build.yml` builds the Windows installer and the signed APK on GitHub. For the APK, add two repository secrets: `ANDROID_KEY_BASE64` (`base64 -w0 depot.jks`) and `ANDROID_KEY_PASSWORD`.

## Files on the device

```
live/                        practice/ has the same layout
  data/2026-12.jsonl         one line per weighment, one file per month
  exports_index.json         which labels are in which Excel export
  archive_log.json           backups made and months removed
  sequence.json              last label number per station
  config.json                settings
```

On Windows this is `%APPDATA%\pk.depot.weighprint\`. On Android it is the app's private storage: **uninstalling the app deletes the records**, so back up first.

A month file is only ever added to. Print results and reprints are extra lines that point at the original weighment:

```jsonl
{"type":"weighment","label_seq":"S1-000123","timestamp":"2026-12-25T18:52:11+05:00","org_id":"ORG-01",...}
{"type":"status","label_seq":"S1-000123","record_ts":"2026-12-25T18:52:11+05:00","at":"...","print_status":"PRINTED"}
{"type":"reprint","label_seq":"S1-000123","record_ts":"2026-12-25T18:52:11+05:00","at":"...","ok":true}
```

## How History behaves

- It opens only the month files the date range touches, and reads each once. Reading and filtering run in a worker, so the screen keeps responding.
- A line cut short by a power failure is skipped, counted and reported. The next record starts on a new line, so damage does not spread.
- **Export to Excel** records a batch and marks its rows as exported, but only after the file is complete. **Export to CSV** is a plain copy and changes no export status.
- **Reprint** sends the original label number, time and barcode with a REPRINT marker. It takes no new number.
- **Manage archive** can back up any month. It removes a month only when even its last day is more than 12 months old and a backup, read back and compared, holds exactly the same bytes. In December 2026 that means November 2025 and earlier.

## Where things are

```
packages/core        all rules, no device access: dates, parsing, filters, totals,
                     Excel/CSV, labels, scale formats, archive rule. Unit tested.
apps/ui/src          screens. platform/tauri.ts and platform/browser.ts are the only
                     files that know where they run.
apps/ui/src-tauri    Rust: files, backups, scale and printer links
tools                hardware simulator
```
