# Volt

A fast, light API client for developers. Desktop-first, offline-first, Windows first.

Volt is built around a real Rust HTTP engine — not a wrapper around `fetch`. Requests run
off the UI thread, responses stream with a size cap, and the interface stays responsive
even on multi-megabyte payloads.

---

## Status

**Phase 1 — Foundation.** HTTP/1.1 and HTTP/2 over TLS, params, headers, JSON/text/form
bodies, a virtualised response viewer, cancellation, and friendly error handling.

**Phase 2 — Library.** Workspaces, collections, nested folders, saved requests, request
history and state restore, all on SQLite with migrations and transactions.

**Phase 3 — Environments and auth.** `{{variables}}` resolved at send time, secrets held
in the OS credential vault, Basic / Bearer / API-Key authorization.

**Phase 4 — Import.** cURL, Postman collections and environments, OpenAPI 3 and
Swagger 2 (JSON and YAML), behind one Smart Import that detects the format itself.

**Phase 5 — Code.** Generate a request as code in twelve languages, and read a request
back out of a pasted snippet.

**Phase 6 — Settings and capabilities.** A working settings page, light and dark themes,
and one capability table deciding what the app may do.

**Phase 7 — Runner, export, tests and documentation.** Run a collection or folder in
order; export it as Volt's own format, Postman v2.1 or a cURL script; assert on responses
and capture values from them; generate Markdown or HTML reference documentation.

**Phase 8 — GraphQL and the harder authorization schemes.** GraphQL as a body type, with
the query and its variables. RFC 7616 Digest (MD5, MD5-sess, SHA-256, SHA-512-256) and
the older RFC 2069. OAuth 2.0 client credentials and password grants, with the token held
in memory and never written down. The authorization code grant with PKCE is not built,
and is deliberately absent from the dropdown rather than present and broken.

**Phase 9 — Networks that are not simple.** An HTTP or SOCKS5 proxy with a bypass list,
client certificates over PEM, and a cookie jar that records names and never values.

**Phase 10 — Data-driven runs.** Point the runner at a CSV or JSON file and it runs one
pass per row, then writes a report.

**Phase 11 — Files and git.** A collection can be written out as a folder of JSON files
and read back, so it lives in a repository and diffs like code. Volt drives git itself —
status, commit, pull, push — over the porcelain v2 format, with argv vectors and never a
shell. Credentials in a remote URL are scrubbed from every message it shows. One
repository holds the whole collections folder, so a team has one remote rather than one
per collection.

**Phase 12 — Variable layers.** Globals and a collection's own variables sit underneath
whichever environment is selected: globals, then collection, then environment, then
anything captured from a response. This is what makes one active environment enough — two
collections each keep their own `baseUrl` and share one environment without switching
between them. Imported collections land their variables where they work: a Postman
collection's `variable` block and an OpenAPI document's server URL describe the
collection, not a choice between environments, so they resolve with nothing selected.

Cloud sync, team workspaces and AI assistance are named but not written.
`ARCHITECTURE.md` says where each would attach and what it would genuinely cost. The UI
labels them "not built yet" — never "upgrade", because there is nothing to buy.

---

## Stack

| Layer | Choice | Why |
| --- | --- | --- |
| Shell | **Tauri 2** | Uses the OS webview (WebView2 on Windows) instead of bundling Chromium. A fraction of Electron's memory and binary size. |
| Backend | **Rust** | The HTTP engine, cancellation and logging live here. No GC pauses, real async. |
| HTTP | **reqwest + rustls** | HTTP/2, gzip/brotli, cookies, connection pooling. `rustls-tls-native-roots` validates against the OS trust store, so corporate CAs keep working without OpenSSL. |
| UI | **React 19 + TypeScript** | Mature ecosystem for a dense, keyboard-driven interface. |
| State | **Zustand** | Small, selector-based, no boilerplate. |
| Editor | **CodeMirror 6** | JSON editing with linting and bracket matching, without pulling in Monaco. |
| Storage | **SQLite (rusqlite, bundled)** | Real transactions and indexes, compiled in — no server, no external DLL, no runtime dependency on a system SQLite. |
| Build | **Vite 7** | Fast dev server and small production bundles. |

---

## Architecture

Business rules live outside the components. The UI renders state and dispatches intent;
it never builds a request itself.

```
src/                        Presentation (React)
  components/
    ui/                     Design system: Button, Input, Tabs, Toast, EmptyState, …
    layout/                 TopBar, Sidebar, MainArea, StatusBar
    request/                URL bar, config tabs, key/value tables, body editor
    response/               Response viewer
    editor/                 CodeMirror JSON editor
  core/                     Domain logic — pure, testable, no React
    types.ts                The wire contract shared with Rust
    urlSync.ts              URL ⇄ params synchronisation
    api.ts                  Tauri IPC boundary
    import/                 One importer per format, behind a detector
      types.ts              The neutral tree every importer produces
      detect.ts             Format detection and the single entry point
      curl.ts               Shell tokeniser, then flag parsing
      postman.ts            Collections (v2.0/v2.1) and environments
      openapi.ts            OpenAPI 3 and Swagger 2, JSON or YAML
      code/                 Reads a request back out of source code
      persist.ts            Turns a parsed tree into stored rows
    codegen/                One generator per language
      types.ts              The normalized request every generator reads
      normalize.ts          Variables, auth and content type, resolved once
      escape.ts             Per-language string escaping
      generators/           shell, javascript, python, java, dotnet, php, go, dart
  hooks/                    useRequestRunner, useDragResize
  store/                    Application state

src-tauri/src/              Infrastructure (Rust)
  http/
    engine.rs               Request execution, cancellation, error mapping
    types.rs                Serde mirror of core/types.ts
  storage/
    db.rs                   Connection, pragmas, blocking-pool wrapper
    migrations.rs           Versioned schema upgrades
    models.rs               Workspace, Collection, Folder, SavedRequest, HistoryEntry
    workspaces.rs …         One repository per entity
  security.rs               What counts as a secret (logging + history agree)
  logging.rs                Levels, rotation, credential redaction
  commands.rs               Tauri command surface for persistence
  lib.rs                    Wiring
```

### Storage

SQLite lives at `%LOCALAPPDATA%\Volt\volt.db` in WAL mode with foreign keys enforced.

Repository functions are synchronous and take a `&Connection`, which makes them directly
testable and equally usable inside a transaction. `Db::call` runs them on the blocking
pool, so no query ever occupies a thread the window depends on. Anything spanning more
than one row — duplicating a collection, deleting a folder — runs in a transaction and
rolls back as a unit.

Schema changes go in `migrations.rs` as a new numbered entry. Migrations only ever move
forward; the database is never dropped or recreated to resolve a schema problem.

### Import

Every importer parses text into the same neutral tree and writes nothing. The UI shows
that tree as a preview; only on confirmation is it turned into rows. An import therefore
cannot half-populate the sidebar, and it never modifies what is already there — a name
that clashes is suffixed rather than merged.

Detection is content-based, not extension-based: the text is parsed once as JSON then as
YAML, offered to every importer, and the most confident one wins. A low-confidence guess
asks the user instead of proceeding.

Anything that cannot be represented — a Postman test script, an OAuth grant, a file
upload — becomes a warning attached to the item it came from. Nothing is dropped in
silence.

### Code generation

Every generator reads the same `NormalizedRequest`, built once by `normalize.ts`. That is
where authorization becomes an ordinary header or query parameter, where a content type
is inferred, and where variables are either kept as `{{name}}` or substituted. No
generator knows what Basic auth is; adding a language is one file plus one registry line.

**Secrets never enter generated code.** A secret variable becomes a named placeholder
(`YOUR_TOKEN`), and so does a credential typed straight into the Authorization tab. The
panel says which placeholders it used. Real values appear only when a caller explicitly
asks — nothing in the UI does.

### Code import

Snippets are parsed, never executed. A brace-matching scanner isolates the interesting
spans and regexes are applied only inside them, so a `}` in a JSON body cannot derail the
parse. What cannot be read — a URL built by a function, a body assembled at runtime —
becomes a warning, and the rest is still imported.

Round-trip tests generate code from a request, read it back, and require the two to
describe the same call.

### Plans and capabilities

`src/core/capabilities.ts` and `src-tauri/src/license.rs` hold the same table: for each
capability, the lowest plan that includes it and whether it exists yet. Nothing else asks
"is this Pro?" — callers ask whether a *capability* is available.

Two properties are enforced by tests. Everything the app actually ships is available on
the free plan, so a built feature can never end up behind a paywall that has no way to be
paid. And a capability that is not implemented is refused on every plan, so no plan ever
advertises a feature that is not there.

The plan is read in Rust, because a licence signature checked in the webview is a
signature the user controls. Today it reads `VOLT_PLAN` for development and otherwise
returns Free.

### History and secrets

Every execution is recorded, capped at 5 000 entries per workspace. Credentials are
removed before anything is written: sensitive header and parameter *values* are dropped
while their names are kept, so an entry stays readable and can be reopened. Entries that
lost something are flagged, and the UI says so rather than replaying a blank token.

### The wire contract

`src/core/types.ts` and `src-tauri/src/http/types.rs` describe the same JSON. They are
pinned by `src-tauri/tests/contract_test.rs`, which deserialises the exact payload the
frontend sends. A rename on either side fails the test rather than every request at
runtime.

### Query params

The params table and the URL bar stay in sync in the UI (`core/urlSync.ts`), and the
engine merges the params into the URL again before sending (`engine::apply_params`). The
merge is idempotent, so the two layers cannot disagree about what actually goes out.

---

## Running it

```bash
npm install
npm run tauri dev       # dev server + desktop window with hot reload
```

### Tests

```bash
npm test                                              # frontend logic + UI (vitest)
npm run typecheck                                     # app and test sources
cd src-tauri && cargo test                            # engine, storage, contract — offline
cd src-tauri && cargo test --test network_test -- --ignored   # real HTTPS, needs internet
```

`src/core/ipcContract.test.ts` reads the Rust sources and checks that every `invoke`
call still matches a registered command and its argument names — the one class of bug
that type checking cannot catch on either side.

The default Rust suite runs against a local TCP server and needs no network. Tests that
hit the internet are marked `#[ignore]` so the suite stays deterministic.

### Release build

```bash
npm run tauri build
```

Outputs:

- `src-tauri/target/release/volt.exe` — standalone executable
- `src-tauri/target/release/bundle/nsis/` — NSIS installer
- `src-tauri/target/release/bundle/msi/` — MSI installer

---

## Logging

Levels: `ERROR`, `WARN`, `INFO`, `DEBUG`. Default is `DEBUG` in dev builds and `INFO` in
release; override with the `VOLT_LOG` environment variable.

Log file: `%LOCALAPPDATA%\com.volt.api-client\logs\volt.log`, rotated at 5 MB.

That directory holds the database too, and is deliberately **not** the directory Volt is
installed into — the NSIS installer puts the executable in `%LOCALAPPDATA%\Volt`, and
data sharing a folder with a program is one cleanup routine away from being deleted with
it. A 0.1.0 Beta database is moved across, with its journal files, the first time a newer
build starts.

Credentials never reach a log line. `Authorization`, `Cookie`, `X-Api-Key` and anything
containing `token`, `secret` or `password` are replaced with `<redacted>`; URLs are
logged without credentials or query string. Raw error chains — which can embed a full
URL — are restricted to developer builds.

---

## Keyboard

| Shortcut | Action |
| --- | --- |
| `Ctrl` `N` | New request |
| `Ctrl` `S` | Save request |
| `Ctrl` `Enter` / `F5` | Send request |
| `Ctrl` `W` | Close tab (asks about unsaved changes) |
| `Ctrl` `K` | Search |
| `Ctrl` `,` | Settings |
| `Enter` in the URL bar | Send request |
| Paste a cURL command in the URL bar | Expands into the whole request |

---

## Roadmap

| Phase | Scope |
| --- | --- |
| 1 ✅ | HTTP engine, request editor, response viewer, error handling |
| 2 ✅ | Workspaces, collections, folders, saved requests, SQLite storage, history, state restore |
| 3 ✅ | Environments, `{{variables}}`, secrets, Basic/Bearer/API-Key auth |
| 4 ✅ | Smart Import: cURL, Postman, OpenAPI 3, Swagger 2 |
| 5 ✅ | Code generation (12 languages) and code import (8 languages) |
| 6 ✅ | Settings, themes, capability and licence architecture |
| 7 ✅ | Collection runner, export (Volt / Postman / cURL), assertions and captures, Markdown and HTML documentation |
| 8 ✅ | GraphQL bodies, Digest, OAuth 2.0 client credentials and password grants |
| 9 ✅ | Proxy with bypass list, client certificates, cookie jar |
| 10 ✅ | Data-driven runs from CSV or JSON, with a report |
| 11 ✅ | Collections as folders of files, and git: status, commit, pull, push |
| 12 ✅ | Global and collection variable layers |
| Next | OAuth 2.0 authorization code grant with PKCE; then AI assistant, cloud sync, teams |

---

## Licence

Volt is proprietary. `LICENSE.txt` holds the terms, and the installer shows them before
it copies anything.

In short: use it on your own machines, for your own work, personal or commercial;
do not redistribute it or resell it. Your collections, requests and credentials stay on
your computer — Volt has no telemetry, no analytics and no account, and everything you
create with it is yours.

The open source components Volt is built on keep their own licences, listed in
`THIRD_PARTY_NOTICES.txt`, which is installed alongside the application.
