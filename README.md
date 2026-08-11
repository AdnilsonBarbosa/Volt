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

Log file: `%LOCALAPPDATA%\Volt\logs\volt.log`, rotated at 5 MB.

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
| 6 | Free/Pro capabilities, AI assistant, cloud sync, teams |
