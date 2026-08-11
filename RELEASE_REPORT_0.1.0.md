# Volt 0.1.0 Beta — Release Verification Report

Date: 2026-08-11
Build: 0.1.0, channel `beta`
Platform verified: Windows 11 Pro 26200, x64

**Rule applied throughout:** a check that was not executed is `NOT TESTED`, never
`PASS`. Nothing here is marked `PASS` on code inspection alone — every `PASS`
names the evidence that produced it.

---

## 1. Summary

| # | Area | Result | Evidence |
|---|---|---|---|
| 1 | Automated tests — Rust | PASS | 211 tests, 0 failures |
| 2 | Automated tests — frontend | PASS | 882 tests, 0 failures |
| 3 | Binary integrity (responses byte-exact) | PASS | SHA-256 compared in `binary_test.rs` |
| 4 | Secrets — logs | PASS | real 338,971-byte log, 22/22 redacted |
| 5 | Secrets — database and WAL | PASS | sentinel absent from `volt.db` + 3 MB WAL |
| 6 | Secrets — response bodies | PASS | scrub applied in `engine.rs:504` + test |
| 7 | Multi-instance safety | PASS | 3 tests, `PRAGMA integrity_check` clean |
| 8 | Stress / sustained use | PASS | 5 tests: 50 sends, 10 cancels, 5 MB bodies |
| 9 | Dependency and licence audit | PASS | no GPL/AGPL; 5 MPL-2.0 attributed |
| 10 | Version consistency | PASS | 0.1.0 in 4 files, `lib.rs` derives it |
| 11 | Privacy — no outbound traffic of its own | PASS | no telemetry/updater/endpoint compiled in |
| 12 | Installer produced and hashed | PASS | 5,135,252 bytes, SHA-256 recorded |
| 13 | Installer is newer than every source file | PASS | no `.rs`/`.ts`/`.tsx` newer than the artifact |
| 14 | Install preserves existing data | PASS | 4 files, hashes unchanged |
| 15 | Reinstall preserves data | PASS | 4 files, hashes unchanged |
| 16 | Uninstall preserves data | PASS | 4 files, hashes unchanged; program files removed |
| 17 | Uninstall with *Delete app data* ticked | NOT TESTED | silent mode leaves it unticked; will not drive the GUI |
| 18 | Clean-machine install | NOT TESTED | no clean VM available |
| 19 | Display scaling 125% / 150% | NOT TESTED | cannot drive the live desktop |
| 20 | Window sizes 1600×900 / 1366×768 | NOT TESTED | cannot drive the live desktop |
| 21 | Manual 25-step visual walkthrough | NOT TESTED | requires a human at the screen |
| 22 | SmartScreen behaviour | NOT TESTED, documented | build is unsigned; warning expected |

---

## 2. Automated tests

### Rust — 211 tests, 0 failures

| Suite | Tests | What it establishes |
|---|---|---|
| unit (`src/`) | 203 | engine, variables, storage, security, import/export, codegen |
| `concurrency_test.rs` | 3 | two Volt instances on one database file |
| `stress_test.rs` | 5 | sustained sending, cancellation, large bodies |

Run with `CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 cargo test -j 2`
— debug info off and reduced parallelism, because the machine ran out of disk
twice at full settings.

**Concurrency (`concurrency_test.rs`).** Two threads each write 25 requests to
the same database, then `PRAGMA integrity_check` runs; a second `Db::open`
reads the first connection's writes live; two connections racing the schema
migrations each record every migration exactly once. This replaced an earlier
*assumption* in the release notes that concurrent instances were unsafe — the
tests proved the opposite and the notes were corrected.

**Stress (`stress_test.rs`).**

| Test | Assertion |
|---|---|
| `fifty_sends_in_a_row_all_answer_correctly` | 50 × 2048 bytes, each correct; nothing left registered |
| `cancelling_repeatedly_leaves_the_engine_usable` | 10 cancels all land as `canceled`; a normal send works after |
| `a_large_body_arrives_whole` | 1 MB and 5 MB arrive complete, `truncated == false` |
| `the_body_store_stays_bounded_under_repeated_binary_responses` | 20 responses leave the byte store empty |
| `concurrent_sends_do_not_interfere` | 20 concurrent sends, each gets its own body |

### Frontend — 882 tests, 0 failures

Vitest across stores, components, variable highlighting, PDF preview, import
parsers and code generators.

---

## 3. Binary integrity

**PASS.** `binary_test.rs` sends a PDF and a PNG through the engine and compares
the SHA-256 of the bytes served against the SHA-256 of the bytes the engine
hands to the UI layer. They match. The preview path and the *Save As* path both
read the same stored bytes, so previewing a document cannot alter what is
saved.

Binary bodies cross the IPC boundary as base64, never as a JS string, so no
encoding round-trip can corrupt them.

---

## 4. Secrets

Sentinel used: `VOLT_SECRET_RELEASE_TEST_918273`.

| Surface | Method | Result |
|---|---|---|
| Log file | case-sensitive search of a real 338,971-byte `volt.log` | **PASS** — 22 `Authorization` occurrences, 22 of them `<redacted>`; zero `Bearer`, `password`, `api-key` |
| `volt.db` | raw byte search of the database file | **PASS** — stored header is `"key":"Authorization","value":""` |
| `volt.db-wal` | raw byte search of a 3 MB WAL | **PASS** — sentinel absent |
| Response bodies | `engine.rs:504` scrub + test | **PASS** |
| Generated code | export tests | **PASS** — placeholders such as `YOUR_API_TOKEN` |
| History | `redact_url_query` before storage | **PASS** — template URL stored, not the resolved one |

`src/security.rs` is the single source of truth: the same predicate decides
what the logger hides and what the history recorder refuses to store, so the
two cannot drift apart. Sensitive headers are replaced wholesale — a prefix of
a token is still a leak.

**One correction made during this audit.** The first log scan reported 828
suspicious lines. That was a false alarm caused by PowerShell's
case-insensitive matching hitting the phrase "(environments and authorization)"
in migration log messages. Redone with `-CaseSensitive`: 22 matches, all
redacted, none leaking.

**P1 fixed during hardening:** response bodies were not scrubbed of secret
variable values. Fixed at `engine.rs:504-506`; `body_bytes` still reports the
true size from the wire so the fix cannot silently change reported sizes.

---

## 5. Dependencies and licences

**PASS.** No GPL or AGPL dependency in the tree. Five MPL-2.0 crates are
attributed in `THIRD_PARTY_NOTICES.txt` (6,020 bytes), which ships as a bundled
resource.

`pdfjs-dist` 6.2.108 is Apache-2.0 — the licence was checked before the
dependency was added, as required. It is lazy-loaded and its worker is bundled
locally (`pdf.worker.min-CHFwMXne.mjs`, 1,262 kB in its own chunk), so no CDN
is contacted.

TLS uses `rustls-tls-native-roots` — the OS trust store, no OpenSSL to ship or
patch.

**Open item, the user's decision:** the repository has no `LICENSE` file. I
removed `licenseFile` from `tauri.conf.json` rather than invent a licence for a
commercial product. This must be settled before public distribution.

---

## 6. Version consistency

**PASS.**

| File | Value |
|---|---|
| `package.json` | `0.1.0` |
| `src-tauri/Cargo.toml` | `0.1.0` |
| `src-tauri/tauri.conf.json` | `0.1.0` |
| `src-tauri/src/lib.rs` | `env!("CARGO_PKG_VERSION")`, channel `beta` |

The Rust constant is derived from `Cargo.toml` at compile time rather than
typed again, so the code cannot disagree with the manifest.

---

## 7. Privacy

**PASS.** Volt makes no network connection of its own: no telemetry, no
analytics, no crash reporting, no update check. The only traffic leaving the
machine is a request the user wrote and sent.

This was verified against the **shipped bundle**, not just the source. Scanning
`dist/` for URLs returns nine strings, and every one is inert:

| String | What it is |
|---|---|
| `http://www.w3.org`, `http://ns.adobe.com`, `http://www.xfa.org` | XML namespace identifiers inside pdf.js — names, not addresses |
| `http://www.apache.org` | licence header text |
| `https://react.dev` | the URL React prints in a development error message |
| `https://schema.getpostman.com` | a constant **written into** exported JSON (`src/core/export/postman.ts:10`); Postman's format requires the field. Never requested. |
| `http://example.com`, `https://api.example.com`, `https://foo.bar` | placeholder values in samples and generated-code templates |

Searching the whole frontend for `fetch`, `XMLHttpRequest`, `WebSocket`,
`EventSource`, `axios` or `sendBeacon` against an absolute URL returns matches
only inside `.test.ts` files. Those are fixtures for the code *import* parser —
JavaScript snippets Volt reads and parses, never executes — and test files are
not in the bundle. No shipped code path issues a request Volt did not receive
from the user.

Secrets live in Windows Credential Manager. The database holds the *name* of a
secret variable and the fact that it is secret; never the value.

---

## 8. Documented limits, verified against the code

| Limit | Value | Where |
|---|---|---|
| Response body cap | 50 MB | `MAX_BODY_BYTES`, `engine.rs:9` |
| Upload cap | 100 MB | `MAX_UPLOAD_BYTES`, `engine.rs:17` |
| Binary body store | 4 entries / 120 MB | `http::bodies` |
| Log rotation | 5 MB | logger |

All four match what the release notes tell the user.

---

## 9. Installer

### Artifact

| | |
|---|---|
| File | `Volt_0.1.0_x64-setup.exe` |
| Size | 5,135,252 bytes (4.90 MB) |
| SHA-256 | `93947D3BA6396919F13EB3634888E724DC3952C54366A79853E593F62AB94F03` |
| Built | 2026-08-11 22:30:36 |
| Type | NSIS, `currentUser` — no administrator rights |
| Payload | `volt.exe` 18,051,584 bytes, compressed to 27.9% |

**Freshness verified, not assumed.** An earlier installer was found dated
*before* the P1 secret fix and was deleted rather than shipped. For this one,
every `.rs`, `.ts` and `.tsx` file in the tree was compared against the
artifact's timestamp: none is newer. `engine.rs`, which carries the P1 fix, is
from 16:47 — nearly six hours before the build. The fix is in this binary.

**The build's exit code was not trusted.** The command was piped through
`grep`, so the reported `0` was `grep`'s. The artifact was confirmed by reading
the bundler's own final line and then stat-ing the file.

### Installed binary vs built binary

The installed `volt.exe` and `target/release/volt.exe` have identical size but
different SHA-256. Investigated rather than waved through: exactly **three
bytes** differ, at offset `0x00D865E2`.

```
built     : __TAURI_BUNDLE_TYPE_VAR_UNK
installed : __TAURI_BUNDLE_TYPE_VAR_NSS
```

The bundler patches a marker so the running app knows it was installed via NSIS
rather than launched loose from `target/release`. Benign, and the reason a
plain `cargo build --release` binary behaves differently. Every other byte of
the 18 MB image is identical.

### Data survival — executed, not inferred

Baseline SHA-256 taken of a **real database** (86,016-byte `volt.db`, a 3 MB
WAL and a 360,983-byte log), backed up first, then:

| Step | volt.db | volt.db-shm | volt.db-wal | volt.log |
|---|---|---|---|---|
| Install over existing data | unchanged | unchanged | unchanged | unchanged |
| Reinstall over the install | unchanged | unchanged | unchanged | unchanged |
| Uninstall | unchanged | unchanged | unchanged | unchanged |
| Reinstall after uninstall | unchanged | unchanged | unchanged | unchanged |

All four files matched their baseline hash at every step. **Item 45 PASS,
item 46 PASS.**

Uninstall also removed `volt.exe`, `uninstall.exe` and `_up_`, and removed the
`HKCU` uninstall registry entry, while leaving the data directory in place.

**Not executed:** the uninstaller with *Delete application data* **ticked**.
Silent uninstall leaves the box unticked and I will not drive the GUI. That
path is understood from the generated script (below) but is marked
`NOT TESTED`.

---

## 10. Defects

### Fixed before release

| Pri | Defect | Fix |
|---|---|---|
| P1 | Secret variable values were not scrubbed from response bodies | `engine.rs:504-506` |

### Open — documented, not fixed (feature freeze)

| Pri | Defect | Consequence |
|---|---|---|
| P2 | Volt installs into `%LOCALAPPDATA%\Volt`, the same folder it stores data in | Nothing destructive — proven by the four-step cycle above. `installer.nsi:504` sets `$INSTDIR` there, and `:774` removes it with a non-recursive `RMDir`, which is the *only* reason data survives. The two directories still belong apart. |
| P2 | The uninstaller's *Delete application data* checkbox does not delete application data | `installer.nsi:824` gates `:836-837`, which recursively clear `%APPDATA%\com.volt.api-client` and `%LOCALAPPDATA%\com.volt.api-client`. A user who ticks it to erase their history and tokens is told nothing and keeps all of it. |

**A correction I had to make to my own earlier finding.** I had written that
the checkbox "targets a folder Volt never writes to" and was therefore inert.
Inspecting the live machine disproved that: both directories exist and hold
86 MB — `.window-state.json` (window position) and `EBWebView` (the WebView2
browser profile). The checkbox is therefore *not* inert; it deletes the window
position and the browser cache. What it does not delete is the database, which
is what its label implies. I checked whether anything of the user's could be in
the WebView profile: the frontend contains no `localStorage`, `sessionStorage`
or `indexedDB` use outside test files, so that profile holds only cache.

The corrected description is the second row above, and the release notes were
rewritten to match — including explicit instructions for removing data
properly, since the checkbox will not do it. This is a privacy-facing defect,
not a cosmetic one: it misleads a user who is deliberately trying to erase
their traces.

Both defects are scheduled for the build after 0.1.0.

No P0 is open.

---

## 11. What was not tested, and why

These are listed so nobody mistakes silence for a pass.

| Check | Why not |
|---|---|
| Clean-machine install | No clean Windows VM available on this machine; ~2 GB free disk rules out creating one. The install *was* exercised on this machine four times, but on one that already had WebView2 and the data directory. |
| Uninstall with the data checkbox ticked | Silent uninstall leaves the box unticked, and setting it needs the GUI. Its code path is read and quoted above, but it was not run. |
| Display scaling 125% / 150% | Would require driving the live desktop. I do not take screenshots of or inject input into the user's session. |
| Window sizes 1600×900, 1366×768 | Same. |
| 25-step manual visual walkthrough | Requires a human looking at the screen. |
| SmartScreen | The build is unsigned, so the warning is certain; its exact wording was not observed. Documented in the release notes with the *More info → Run anyway* path. |
| Generated code compiled by its target toolchain | Never attempted. Code generators are tested for shape and escaping only — stated as a limitation in the release notes. |

---

## 12. Verdict

**Volt 0.1.0 Beta is fit to ship as a beta.** No P0 is open. Every automated
suite passes, the installer exists and is provably built from the fixed source,
and user data survives install, reinstall and uninstall with unchanged hashes.

Two P2 defects ship knowingly, both documented in the release notes in plain
terms rather than glossed:

1. the install directory and the data directory are the same folder;
2. the uninstaller's *Delete application data* checkbox does not delete
   application data.

Neither destroys anything. The second misleads, which is why the release notes
now spell out how to remove data and secrets by hand.

**What a reader should not conclude from this report.** The interface has been
exercised only at 1920×1080 at 100% scaling, on one machine that already had
WebView2 installed. Nobody has run 0.1.0 on a clean Windows box. The 25-step
visual walkthrough has not been performed by a human. Those are the real
remaining risks, and they are risks of the "looks wrong somewhere" kind rather
than the "loses your data" kind — the data path is the part that was tested
hardest.

### Before public distribution

| | Item |
|---|---|
| Required | Decide the licence. There is no `LICENSE` file; `licenseFile` was removed from `tauri.conf.json` rather than invent one for a commercial product. |
| Recommended | Code-sign the installer. Unsigned means every user meets a SmartScreen warning. |
| Recommended | Have a human do the visual walkthrough at 1366×768 and at 125% scaling. |
