# Fogo 0.1.0 Beta

A desktop API client for building, sending and inspecting HTTP requests.
Windows first, built on Tauri and Rust rather than Electron.

This is a **beta**. It is stable enough for daily use and its data format is
versioned and migrated, but it has not yet been used by many people on many
machines. Read *Known limitations* before you rely on it.

---

## Highlights

**Reports render inside the app.** A response with `application/pdf` is shown
as a document — pages, scroll, zoom — not as bytes. Testing a report endpoint
no longer means downloading a file and switching windows.

**Import brings collections over intact.** Postman collections and
environments, OpenAPI 3, Swagger 2 and cURL commands. One dialog detects the
format itself, shows a preview before writing anything, and warns about
anything it could not carry across rather than dropping it silently.

**Credentials stay in the operating system's vault.** Secrets go to Windows
Credential Manager, never into Fogo's own database — verified by a test that
searches the raw database file for a sentinel value.

**Variables where you write them.** `{{baseUrl}}` is highlighted in the URL,
in headers, in the body and in the auth fields. Click one to edit its value or
create it; the request itself keeps the template.

---

## Features

### Requests
- GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS
- Query parameters kept in sync with the URL, both directions
- Headers with autocomplete
- Bodies: JSON (with linting), text, multipart form, url-encoded
- File uploads in multipart forms
- Per-request timeout and redirect handling
- Cancel a request in flight

### Authorization
- No auth, Basic, Bearer, API key (header or query)
- Values can be `{{variables}}`; the resolved credential never reaches the UI

### Environments and variables
- Multiple environments per workspace, switched from the top bar
- Variables resolved at send time, in Rust — the saved request keeps its
  template
- Secret variables stored in the OS credential vault
- A request with an unresolved variable is **not sent**; the missing names are
  reported instead
- Values captured from a response last for the session and are never written
  to disk

### Collections
- Workspaces, collections, nested folders, saved requests
- Rename, duplicate, move, delete, reorder
- Export as Fogo's own format, Postman v2.1, a cURL script, or documentation
  (Markdown or a self-contained HTML page)

### Responses
| Content | Shown as |
| --- | --- |
| JSON | Pretty or raw, virtualised, syntax-highlighted |
| Text, HTML, XML, CSV | Plain text, virtualised |
| PDF | Rendered pages with zoom, fit-width and paging |
| PNG, JPEG, WebP, GIF | Image with fit and zoom |
| Anything else | A file card with its name, type and size |

Every response can be saved to disk byte-for-byte, or opened in the system's
own application.

### Testing
- Assertions per request: status, response time, headers, body text, JSON
  fields
- Captures: copy part of a response into a variable for the next request
- Collection runner: run a collection or folder in order, with a pass/fail
  summary

### History
- Every execution recorded with status, duration, size and time
- Sensitive headers and query parameters stripped before it is stored
- Reopen or repeat any entry

---

## Installation

1. Run `Fogo_0.1.0_x64-setup.exe`.
2. Fogo installs for the current user — no administrator rights needed.
3. Launch it from the Start menu.

**Windows will warn you** that the publisher is unknown. This build is not
code-signed; a certificate is planned but not in place for the beta. Choose
*More info* → *Run anyway* if you are willing to.

Requires Windows 10 or later. WebView2 is used for the interface and is part
of Windows 11 and current Windows 10 installs; if it is missing, the installer
fetches it.

---

## Supported imports

| Format | Notes |
| --- | --- |
| Postman collection v2.0 / v2.1 | Folders, auth, bodies, variables, file fields |
| Postman environment | Imported as a Fogo environment |
| OpenAPI 3.0 / 3.1 | JSON and YAML |
| Swagger 2.0 | JSON and YAML |
| cURL | Pasting one into the URL bar expands the whole request |
| Fogo collection | Fogo's own export format |
| Code snippets | JavaScript, Python, PHP, Go, Java, C#, Dart, Ruby |

Imported code is **parsed, never executed**.

## Supported code generators

cURL · JavaScript (fetch, axios) · Python (requests, http.client) · PHP ·
Go · Java (HttpClient, Spring) · C# · Dart

Generated code never contains a real secret. Credentials become named
placeholders such as `YOUR_API_TOKEN`.

---

## Known limitations

These are deliberate for 0.1.0, not defects:

- **Windows only.** The code has no Windows-specific assumptions and the
  secret store is already selected per platform, but no macOS or Linux build
  has been produced or tested.
- **No cloud, accounts, teams or sync.** Everything is local.
- **No automatic updates.** Fogo never contacts a server on its own. You
  install a new build yourself.
- **No proxy settings.** Fogo uses the system trust store for TLS but has no
  proxy configuration screen.
- **No cookie jar UI.** Cookies are kept for the session by the HTTP engine,
  but there is no screen to inspect or edit them.
- **No GraphQL, WebSocket, gRPC or SSE.**
- **No mock server.**
- **Response bodies are capped at 50 MB.** Larger responses are truncated and
  say so.
- **Binary responses are held in memory** — the four most recent, up to
  120 MB total. An older response can no longer be previewed or saved, and
  says so plainly instead of failing.
- **No search inside a response body.** `Ctrl+F` is not implemented.
- **No collapsing of JSON nodes** in the response viewer.
- **Code import for Java, C#, PHP and Dart is pattern-based**, not a real
  parser. It handles ordinary snippets and reports what it could not read.
- **Generated code has never been compiled** by its target toolchain. It is
  tested for shape and escaping, not by running it.
- **Drag and drop** is not implemented in the sidebar. Move To… and
  Move Up/Down do the same job.
- **HAR import** is not supported.

## Known issues

- **Fogo installs into the same folder it keeps your data in**
  (`%LOCALAPPDATA%\Fogo`). Nothing destructive follows from it today —
  neither installing nor uninstalling removes that folder's contents — but the
  two belong apart and will be separated in a later build.
- **The uninstaller's *Delete application data* checkbox does not delete your
  data.** It clears the saved window position and the WebView browser cache
  (`com.fogo.api-client`), not your collections, environments, history or
  settings — those are in `%LOCALAPPDATA%\Fogo\fogo.db` and are left in place.
  If you tick it to erase what Fogo knows about you, it will not do that. See
  *Uninstall* for how to remove your data properly.
- The interface has been reviewed at 1920×1080. Other resolutions and Windows
  display scaling above 100% have not been verified.

---

## Where your data lives

| What | Where |
| --- | --- |
| Database (collections, environments, history, settings) | `%LOCALAPPDATA%\Fogo\fogo.db` |
| Logs | `%LOCALAPPDATA%\Fogo\logs\fogo.log` |
| Secrets | Windows Credential Manager, under `fogo` |
| Application | `%LOCALAPPDATA%\Fogo` |
| Window position and size | `%APPDATA%\com.fogo.api-client\.window-state.json` |
| WebView cache (regenerated freely) | `%LOCALAPPDATA%\com.fogo.api-client\EBWebView` |

The application installs into the same folder its data lives in. Uninstalling
removes `fogo.exe`, `uninstall.exe` and the `_up_` resources folder, then tries
to remove the directory without recursing — so your database and logs are left
behind. This has been tested rather than assumed: a full
install → reinstall → uninstall → reinstall cycle was run against a real
database, and all four data files came through with unchanged SHA-256 hashes at
every step.

The database is SQLite in WAL mode, so `fogo.db-wal` and `fogo.db-shm` sit
beside it. Copy all three together if you back it up by hand.

Running two copies of Fogo at once is safe. WAL mode gives concurrent readers
and serialised writers, and the schema migrations are guarded, so two
instances starting together each record every migration exactly once. This is
covered by tests that write from two connections at the same time and then
run `PRAGMA integrity_check`.

Logs rotate at 5 MB. They never contain a password, an `Authorization` header,
a bearer token or an API key — sensitive header values are replaced with
`<redacted>` before anything is written.

---

## Privacy

Fogo makes **no network connection of its own**. It has no telemetry, no
analytics, no crash reporting and no update check. The only requests that
leave your machine are the ones you write and send.

This is verifiable rather than a promise: the source contains no hardcoded
endpoint, and no updater or analytics dependency is compiled in.

Secrets are stored by Windows, not by Fogo. Fogo's database holds the *name*
of a secret variable and the fact that it is secret; the value is in Credential
Manager.

Request history stores the URL as you typed it — `{{baseUrl}}/users`, not the
resolved one — precisely so a token in a query string is never recorded.

---

## Uninstall

Uninstall from Settings → Apps, or from the Start menu entry.

**Uninstalling does not delete your data.** Collections, environments, history
and settings stay in `%LOCALAPPDATA%\Fogo` so that reinstalling or upgrading
keeps everything. To remove them, delete that folder yourself.

The uninstaller offers a *Delete application data* checkbox. **In 0.1.0 it does
not remove your data.** What it actually clears is the saved window position
and the WebView browser cache — useful for a clean reinstall, but not the thing
its label promises. Your collections, environments, history and settings stay
in `%LOCALAPPDATA%\Fogo\fogo.db` whether you tick it or not.

**To really remove everything**, do both of these by hand after uninstalling:

1. Delete `%LOCALAPPDATA%\Fogo` — this is the database, the WAL files and the
   logs.
2. Open *Credential Manager* → *Windows Credentials* and remove the entries
   under `fogo` — these are your secret variable values, which are stored by
   Windows and never by Fogo.

Neither the uninstaller nor the checkbox does step 2 for you.
