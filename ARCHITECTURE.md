# Extension points

Where the unbuilt features would attach, and what each one actually needs.

This file exists because "prepare the architecture" is easy to fake. Writing an
empty `AiService` interface today would be a guess about an API that does not
exist yet, and a guess in code is worse than a note in a document: it looks like
a decision. So what follows is the seam and the honest cost — not scaffolding.

Everything named here is listed in `src/core/capabilities.ts` with
`implemented: false`, and the UI says "not built yet" rather than "upgrade".

---

## What already generalises

Three things were built as extension points from the start, and the remaining
features attach to them rather than needing new machinery.

**The capability table.** `src/core/capabilities.ts` and `src-tauri/src/license.rs`
hold the same list. A feature is available when its plan allows it *and* it is
built. No component asks `plan === "pro"`; they ask `allows("aiAssistant")`.
Moving a feature between plans is one line, and a test asserts nothing shipped
is ever gated.

**The plan lives in Rust.** `license.rs::current_plan` is the single place a
licence would be verified. It must stay in Rust: a signature checked in the
webview is a signature an attacker controls. Today it reads `FOGO_PLAN` for
development and otherwise returns Free.

**Storage is already sync-shaped.** Every row has a UUID rather than an
autoincrement id, and `created_at` / `updated_at` on every table. Two databases
can therefore be compared without renumbering. That was a Phase 2 decision made
with sync in mind.

---

## AI assistant

**Attaches to:** a new Tauri command beside `execute_request`, plus a panel next
to `CodePanel`.

**Already in place:** `NormalizedRequest` (`src/core/codegen/types.ts`) is
exactly the structure a model would be asked to produce or explain — method,
URL, headers, body, auth, resolved variables. Generating a request from a
description means producing a `NormalizedRequest`; explaining a 403 means
sending one plus the `HttpResult`.

**What it actually needs:**

- An API key, which is a credential — so it belongs in `SecretStore`
  (`src-tauri/src/secrets.rs`), not in settings.
- A decision about what leaves the machine. Fogo currently sends nothing
  anywhere; an assistant breaks that, and the Privacy section says so today.
  The consent flow is the real work, not the HTTP call.
- Streaming responses, which the current `execute_request` shape does not
  model — it returns once.

**Deliberately not written:** an `AiProvider` trait. Until the first provider is
chosen, its shape would be invented.

---

## Cloud sync

**Attaches to:** `src-tauri/src/storage/` — the repositories are the only code
that writes rows.

**Already in place:** UUID primary keys, timestamps on every table, and a
migration system that can add a `synced_at` column without touching data.

**What it actually needs:**

- An account system, which the app does not have and which the roadmap
  explicitly deferred.
- Conflict resolution. Two machines editing the same request is a product
  decision (last-write-wins? per-field merge? a conflict UI?), not a technical
  one, and writing sync code before answering it produces the wrong sync code.
- A server. There isn't one.

**Deliberately not written:** a `SyncService` with empty methods.

---

## Team workspaces

**Attaches to:** `workspaces` — the table already scopes collections,
environments and history, so a shared workspace is a workspace with an owner
and members.

**What it actually needs:** everything cloud sync needs, plus permissions.
It cannot precede sync.

---

## Collection runner, tests, documentation — built

These three needed nothing external, and they are done. What they turned into:

**Runner** — `src/store/runnerStore.ts` walks the tree with `collectRequests`
and sends one request at a time through the same `executeRequest` a manual send
uses. Sequential on purpose: collections depend on order.

**Tests** — declarative rather than scripted. An assertion is a record
(`source`, `path`, `operator`, `expected`) evaluated in `core/tests/run.ts`
against the response the frontend already holds. A capture copies part of a
response into a variable.

*No JavaScript engine was added.* `boa`/`rquickjs` would have cost minutes of
build time, megabytes of binary, and a sandbox to audit — to run user code,
which is exactly the thing this app otherwise refuses to do. The declarative
form covers status, timing, headers, body text and JSON fields, is safe by
construction, and renders as a form. If arbitrary scripting is ever genuinely
required, the seam is still where it was: a hook before `prepare()` and after
the response.

**Captured values live in memory only** (`src/store/runtimeStore.ts`). They are
usually tokens, and writing a token into SQLite in plain text is what the OS
credential store exists to prevent. They are passed per-send as the `runtime`
argument to `execute_request`, where they override the environment.

**Documentation** — `core/docs/{markdown,html}.ts`, pure functions from the
same `ExportTree` the exporters take. They are two more entries in the export
format list rather than a second dialog and a second build path.

**What may appear in a handout** is decided in one place, `core/redact.ts`: a
`{{variable}}` is a name and is printed; a literal value under a sensitive key
becomes `YOUR_TOKEN`. Documentation and the cURL script both go through it.
Fogo's own backup format does not — that is data, not a handout — but it still
refuses to write the value of a secret variable.

---

## The rule this file follows

An abstraction earns its place when it has **two** callers, or when a decision
would otherwise be scattered. The capability table qualifies — it has fourteen
entries and a dozen call sites. `AiProvider` does not: it would have zero.

The original brief asked to avoid useless abstractions. This is that, written
down.
