# Importing from an installed API client — audit

Done before writing any importer, because the answer decides the architecture.
Everything below was read from a real machine (Windows 11, 2026-08-11), **read
only**: no file belonging to another application was opened for writing, moved
or deleted.

---

## Verdict per application

| App | Installed here | Local data readable? | What Volt should do |
|---|---|---|---|
| Postman 12.22.6 | yes | **no** | detect, then offer *Select Export/File* |
| Bruno 4.0.0 | yes | **yes** | direct import |
| Insomnia | no | untested | detect only, until a machine has it |

---

## Postman — direct import is not possible

Installed at `%LOCALAPPDATA%\Postman` (Squirrel, versions 12.19.6 / 12.20.0 /
12.22.6 side by side). Profile at `%APPDATA%\Postman`.

Collections are **not** in a readable local store. What is on disk:

```
%APPDATA%\Postman\Partitions\<uuid>\IndexedDB\https_desktop.postman.com_0.indexeddb.leveldb
```

That is a Chromium IndexedDB: LevelDB SSTables holding values serialised with
V8's structured-clone format. Reading it would mean implementing three
undocumented, version-coupled layers — the LevelDB log/SSTable format,
Chromium's IndexedDB key encoding, and V8 serialisation — any of which Postman
can change in a point release.

**The decisive evidence is not the format, though — it is the content.**
Scanning every file in the profile for `"_postman_id"` returns exactly **one**
distinct id, `bolsa-pedido-fpif`. Reading the bytes around it shows it sits
inside a **network telemetry record** (`"type":"network"`,
`"severity":"error"`, `"agentUsed":"ipc-new"`), where a collection had been
percent-encoded into a request URL. It is a log of a request the user made, not
a collection library.

Postman 12 keeps collections server-side and syncs them; the local partition is
a cache and a log. A machine with 18 collections in the Postman UI will still
have almost nothing importable on disk, and nothing at all without being logged
in — which the requirements explicitly forbid depending on.

So Postman takes the fallback branch that the requirements themselves specify:

> Direct import is not available for this installation
> [Select Export/File]

Postman's own *Export* produces collection v2.1 and environment JSON, which
Volt's existing importer already reads. The fallback is therefore a complete
path, not a dead end.

## Bruno — direct import works

Config at `%APPDATA%\bruno`. Collections are **not** kept inside the profile:
they are ordinary folders of `.bru` files wherever the user put them. The
profile only records where they are.

`ui-state-snapshot.json` holds a `collections` array, each entry with a
`pathname`:

```
C:/Users/barbo/Documents/bruno/Sample API Collection      (exists, 3 files)
C:/Users/barbo/Documents/bruno/Bolsa - Pedido Equival...  (see encoding note)
C:/Users/barbo/Documents/bruno/Global                     (exists, 4 files)
```

This is a stable, documented, plain-text format. Discovery is: read the
snapshot, resolve each `pathname`, walk it for `.bru` files, parse them.

**Encoding note, found the hard way.** Reading `ui-state-snapshot.json` without
declaring UTF-8 turned `Equivalência` into `EquivalÃªncia`, and the resulting
path failed to resolve. The importer must read these files as UTF-8
explicitly — on Windows the default is the ANSI codepage, and any accented
collection name silently becomes a missing folder.

## Insomnia — not installed, so not claimed

No `%APPDATA%\Insomnia`, no `%LOCALAPPDATA%\Insomnia`, no uninstall entry.
Insomnia stores its data as line-delimited JSON (NeDB) which is promising, but
nothing here was verified against a real installation. It is listed as
detectable and reports "not installed"; no importer is claimed to work until
it has been run against a real profile.

---

## Rules the importers follow

- Read only. No file belonging to another application is opened for writing.
- No dependency on the other app running, and no login to any service.
- Secrets held in an OS credential store are not read out of it. A variable
  whose value is not in plain local data is imported as an empty secret for the
  user to fill in, never guessed at.
- Everything lands in one transaction: a failure leaves no partial import.
- A preview is shown, with duplicates and unsupported features listed, before
  anything is written.
