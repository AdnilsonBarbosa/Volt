# The Fogo collection format

This is what `Export → Fogo collection` writes and what Fogo reads back. It is
plain JSON on purpose: a backup you cannot open is not a backup. You should be
able to read it, diff it in a code review, and fix it in a text editor years
from now.

Written by `src/core/export/fogo.ts`, read by `src/core/import/fogo.ts`. The
round-trip tests in `src/core/export/export.test.ts` hold the two together.

## Shape

```json
{
  "format": "fogo.collection",
  "version": 1,
  "exportedAt": "2026-08-10T22:31:07.000Z",
  "collection": {
    "name": "Billing API",
    "description": "Invoices and payments",
    "requests": [],
    "folders": []
  },
  "variables": []
}
```

`format` is the marker. Detection keys off it alone, which is why a Postman
file is never mistaken for this one and vice versa.

`version` is bumped only when the shape changes in a way an older reader cannot
handle. A file from a newer version is still read — the shape is additive — and
the import report says plainly that anything newer was not imported.

### Requests

```json
{
  "name": "Create invoice",
  "method": "POST",
  "url": "{{baseUrl}}/invoices",
  "params": [{ "id": "…", "key": "dryRun", "value": "true", "enabled": false }],
  "headers": [{ "id": "…", "key": "Accept", "value": "application/json", "enabled": true }],
  "body": { "type": "json", "raw": "{\"amount\": 10}", "form": [] },
  "auth": { "type": "bearer", "token": "{{token}}" }
}
```

* `url` is stored **unresolved**. `{{variables}}` stay as written — a resolved
  URL can carry a token in a query string, and this file is meant to be shared.
* `body.raw` is stored unresolved too, which means a JSON body routinely is
  **not valid JSON**: `{"idEntrevista": {{idEntrevista}}}` is the normal shape
  of a request, not a mistake. The editor validates it as it will be once
  resolved (see `core/variables/jsonWithVariables`), and Rust substitutes
  immediately before sending.
* `body.type` is one of `none`, `json`, `graphql`, `text`, `form`,
  `urlencoded`. Every half is always present, so switching a body back to JSON
  does not lose what was typed.
* A **GraphQL** body keeps the query in `raw` and the variables document in
  `graphqlVariables`, as two pieces of text. They are joined into one JSON
  payload in Rust immediately before sending, never here.
* `auth.type` is one of `none`, `inherit`, `basic`, `bearer`, `apikey`,
  `digest`, `oauth2`. A request with `none` means exactly that; it does not
  inherit anything on re-import.
* An **OAuth 2.0** config travels under `auth.oauth2` — the grant, the token
  URL, the client id, the scope. The access token does not: it is fetched in
  Rust at send time and never enters a file. `clientSecret` is blank for the
  same reason every other credential is.
* Row ids are written but ignored on import — new ones are generated, so
  importing the same file twice cannot collide.

### Tests

A request that has assertions or captures carries a `tests` object; one that
has neither omits the key entirely.

```json
"tests": {
  "assertions": [
    { "id": "…", "enabled": true, "source": "json", "path": "data.id",
      "operator": "equals", "expected": "7" }
  ],
  "captures": [
    { "id": "…", "enabled": true, "source": "json", "path": "token",
      "variable": "token", "secret": true }
  ]
}
```

* `source` is one of `status`, `duration`, `body`, `header`, `json`
  (`duration` is not available for captures).
* `operator` is one of `equals`, `notEquals`, `contains`, `notContains`,
  `matches`, `exists`, `notExists`, `lessThan`, `greaterThan`.
* A rule with an unrecognised source or operator is **dropped** on import and
  reported, rather than imported as something it is not.

Captures store the rule only. The value a capture produces lives in memory for
the session and is never written here or into the database.

### Folders

Folders nest, and hold requests and further folders:

```json
{ "name": "Invoices", "requests": [], "folders": [] }
```

Nesting deeper than 25 levels is not imported, and says so in the report.

### Variables

```json
[{ "name": "baseUrl", "value": "https://api.example.com", "enabled": true, "secret": false }]
```

These come from the environment that was active when you exported, and are
imported back as an environment named after the collection.

**A secret's value is never written.** `secret: true` travels so the variable
comes back marked as one, but `value` is empty and the import report names
every secret you have to enter again. This is not configurable: generated and
exported files get pasted into chat windows and committed to repositories.

## What this format does not carry

Nothing is dropped silently — the import report lists what a file could not
bring over. As of today the format itself has no place for:

* arbitrary scripts (Fogo has declarative assertions and captures instead)
* file uploads (unsupported throughout)
* workspace or history data — this is one collection, not the whole database

## The other way to write a collection down

This format is one file, for a backup or a hand-off. A collection can also be
written as a **folder of files** designed to live in a git repository — see
[collection-folder.md](collection-folder.md). Same rules about credentials;
different shape, because a repository wants one file per request and a diff
that reads.

## Other formats

`Export` also writes:

* a **Postman v2.1 collection** — opens in Postman, and Fogo reads it back
* a **shell script of cURL commands** — one command per request, variables left
  as written and listed in the header
* **documentation**, as Markdown or as a single self-contained HTML page

All of those are lossier than the format above; use this one to back up.

The last two are handouts rather than backups, so a credential written directly
into a header or parameter is replaced with a `YOUR_TOKEN`-style placeholder
(`src/core/redact.ts`). The Fogo and Postman formats keep what you typed,
because they are data — but neither ever writes the value of a secret variable.
