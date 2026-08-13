# A collection as a folder, for git

`Save to folder…` on a collection writes it out as a directory of small JSON
files. The folder icon in the sidebar toolbar reads one back in.

**Volt does not implement git — it drives the one you already have.** Every
call is `git` itself, run in the collection's folder. That is a decision about
authentication: your credential helper, SSH agent, personal access token and
second factor are already set up for `git`, and on Windows that means the
Credential Manager. A library would mean reimplementing all of it and still not
reaching those helpers.

The folder picker that opens is the ordinary Windows one, asking which
directory to use. See [the git section](#git) below.

The database is fast and it is private to one machine. Neither of those helps a
team: a collection nobody can review, merge or roll back is a collection that
drifts. This format exists so a collection can be committed like any other
source.

Written and read by `src-tauri/src/filestore.rs`. The round trip is held
together by `src-tauri/tests/filestore_test.rs`.

## Where it goes

Nothing is asked the first time. `Save to folder` writes the collection to
`<collections root>/<slug of its name>`, creating it — the root is your
Documents folder unless Settings → Data says otherwise. Point that at wherever
you keep repositories and saving never asks anything again.

`Save to another folder…` opens the picker, for a collection that belongs
somewhere specific. Either way the choice is remembered, and everything
afterwards — saving again, status, committing — works on that directory.

## Layout

```text
my-api/
  volt.json                    the collection: name, description, auth, variables
  environments/
    dev.json
    staging.json
  01-ping.json                 a request at the top level
  02-users/                    a folder
    folder.json
    01-list-users.json
    02-create-user.json
```

`volt.json` calls itself `volt.collection.folder`. That is deliberately not
`volt.collection`, which belongs to the single-file export — the first build
gave both the same marker, and dropping a folder's `volt.json` into the import
dialog was then claimed with full confidence and produced an empty collection
without a warning. Folders written by that build are still read.

**None of these files imports on its own.** A folder is opened whole, through
the folder button. Dropping one of them into the import dialog now says which
file it is and where the button lives, instead of failing blankly.

## Three decisions

**JSON, not a new language.** A bespoke format would read a little better and
cost a parser, a serialiser, and every bug in both. JSON diffs cleanly, and
every model here is already exercised through it.

**The filename decides the order.** The `NN-` prefix is the only place ordering
lives. Reordering a collection is therefore a rename — visible in a diff, and
something a person can do in a file tree. A file added by hand without a prefix
still imports; it just sorts last.

**No credentials, ever.** This is the whole reason the format is safe to
commit:

| What | What lands in the folder |
| --- | --- |
| A literal token or password | Blank. The type is kept, the value is not. |
| `{{token}}` | Kept — a reference is not a credential. |
| A secret environment variable | Its name and `"secret": true`, with an empty value. |
| A plain environment variable | Its value, as typed. |

The collection's own variables are in `volt.json`, under `variables`, by the
same rules. They belong with the collection rather than in `environments/`
because they are not something to select: they are on for this collection's
requests whatever environment is active. This is what lets a repository carry
its own `baseUrl` — clone it, and the requests resolve without anyone having to
be told which environment to create first.

After importing, the secret variables are there by name and empty. Each
developer fills in their own, and those go to that machine's credential vault —
never back into the folder.

## Writing into a folder that is not empty

Volt refuses a folder that holds something it does not recognise. A folder it
wrote before is rewritten: the files it manages are removed first, so a request
you deleted disappears from the repository instead of lingering.

"Files it manages" means `volt.json`, `environments/`, any `NN-name.json`, and
any directory containing a `folder.json`. A `README.md`, a `.gitignore`, and
anything else you put there are left exactly where they are.

## Importing

An import always creates a **new** collection. Merging into an existing one
needs an identity this format deliberately does not carry — there are no ids in
these files, because ids would collide the moment two people created a request
offline.

A file that cannot be read costs one warning and is skipped; the rest of the
collection still comes in.

## Git

A collection remembers its folder, so it is chosen once. Everything afterwards
— saving again, status, committing — works on that directory. The panel lives
in the collection's settings, beside its authorization.

What it does: shows the branch, how far it has drifted from its remote, and
every changed file with its state; shows a file's diff; commits; pulls and
pushes. What it does not do: clone. Point a collection at a folder inside a
repository you already have, or let Volt initialise one and add the remote with
git yourself.

Four rules the implementation holds to:

* **No shell.** Every call is an argument vector, so nothing typed into Volt
  is ever concatenated into a command line. Paths go after `--`, so a file
  called `--upload-pack=…` is a file and not an option.
* **Nothing hangs.** Every call has a deadline — 30 seconds locally, 120 for
  the network — and `GIT_TERMINAL_PROMPT=0` makes git fail rather than wait on
  a prompt that has no terminal to appear on.
* **No credentials leave.** A remote URL can carry a token and git prints
  remote URLs in its errors, so everything on the way out is scrubbed:
  `https://user:ghp_x@host` becomes `https://***@host`.
* **`pull` only fast-forwards.** A merge commit made by a tool nobody was
  watching is how a repository ends up in a state nobody understands. When the
  two have diverged, Volt says so and leaves it to you.

Status is read with `git status --porcelain=v2 --branch`, which exists to be
parsed, run with `core.quotePath=false` so `pedido-equivalência.json` arrives
as itself rather than as `"pedido-equival\303\252ncia.json"`.

## What is not here yet

The folder is written on request, not kept in step automatically. Editing a
request in Volt does not update the folder, and editing a file does not update
Volt — you write it out again, or read it back in. Live two-way sync needs a
file watcher and an answer to what happens when both sides change, and neither
is worth guessing at.

Cloning is not here either. Neither is choosing a branch, staging part of a
change, or resolving a conflict — all of those are better done in a git client,
and pretending otherwise inside an API client would produce a worse version of
one.
