//! Git, driven through the `git` the user already has.
//!
//! Not libgit2. The decision is about **authentication**: a developer's
//! credential helper, SSH agent, personal access token and second factor are
//! already set up for `git`, and on Windows that means the Credential Manager.
//! A library would mean reimplementing all of it and still not reaching those
//! helpers — which is exactly where integrations like this fall over. It also
//! keeps a large native dependency out of the build.
//!
//! The collection folder is *your* files in *your* repository, committed by the
//! same git you use everywhere else. Fogo only drives it.
//!
//! Three rules hold throughout:
//!
//! * **No shell.** Every call is an argument vector. Nothing the user types is
//!   ever concatenated into a command line, and paths go after `--` so a file
//!   called `--upload-pack=…` is a file and not an option.
//! * **Nothing hangs.** Every call has a deadline, and `GIT_TERMINAL_PROMPT=0`
//!   makes git fail rather than wait on a prompt that has no terminal to
//!   appear on.
//! * **No credentials leave.** A remote URL can carry a token, and git prints
//!   remote URLs in its errors. Everything on the way out is scrubbed.

use serde::Serialize;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

/// Long enough for a big repository, short enough that a wedged call gives up.
const LOCAL_TIMEOUT: Duration = Duration::from_secs(30);

/// Fetching and pushing cross a network and may prompt a credential helper.
const NETWORK_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GitError {
    /// A stable token the interface can branch on.
    pub kind: String,
    pub message: String,
    pub hint: Option<String>,
}

impl GitError {
    fn new(kind: &str, message: impl Into<String>, hint: Option<&str>) -> Self {
        GitError {
            kind: kind.into(),
            message: message.into(),
            hint: hint.map(str::to_string),
        }
    }
}

/// Removes anything that looks like a credential embedded in a URL.
///
/// `https://user:ghp_xxx@github.com/x.git` becomes
/// `https://***@github.com/x.git`. Git prints remote URLs in its errors, and
/// those errors reach the screen, the log file and any bug report pasted out
/// of either.
pub fn scrub(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;

    while let Some(scheme_at) = rest.find("://") {
        let after_scheme = scheme_at + 3;
        // The authority ends at the first `/`, whitespace or end of string.
        let authority_end = rest[after_scheme..]
            .find(|c: char| c == '/' || c.is_whitespace())
            .map(|i| after_scheme + i)
            .unwrap_or(rest.len());

        let authority = &rest[after_scheme..authority_end];
        out.push_str(&rest[..after_scheme]);

        match authority.rfind('@') {
            Some(at) => {
                out.push_str("***");
                out.push_str(&authority[at..]);
            }
            None => out.push_str(authority),
        }

        rest = &rest[authority_end..];
    }

    out.push_str(rest);
    out
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileChange {
    pub path: String,
    /// `modified`, `added`, `deleted`, `renamed`, `untracked`, `conflicted`,
    /// `type-changed`.
    pub state: String,
    /// Whether the change is already in the index.
    pub staged: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// Empty when the repository has no commits yet.
    pub branch: String,
    /// `origin/main`, when the branch is tracking one.
    pub upstream: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub files: Vec<FileChange>,
    /// True when there is nothing to commit.
    pub clean: bool,
    /// True before the first commit, when there is no HEAD to compare against.
    pub unborn: bool,
}

/// Reads `git status --porcelain=v2 --branch`.
///
/// Porcelain v2 exists to be parsed and its shape is guaranteed stable, which
/// is the entire reason it is used instead of the human output. Run with
/// `core.quotePath=false`, so a name like `pedido-equivalência.json` arrives
/// as itself rather than as `"pedido-equival\303\252ncia.json"`.
pub fn parse_status(stdout: &str) -> Status {
    let mut status = Status::default();

    for line in stdout.lines() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            // `(detached)` is git's own wording and is worth showing as-is.
            status.branch = rest.trim().to_string();
        } else if let Some(rest) = line.strip_prefix("# branch.upstream ") {
            status.upstream = Some(rest.trim().to_string());
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for part in rest.split_whitespace() {
                if let Some(n) = part.strip_prefix('+') {
                    status.ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = part.strip_prefix('-') {
                    status.behind = n.parse().unwrap_or(0);
                }
            }
        } else if let Some(rest) = line.strip_prefix("# branch.oid ") {
            status.unborn = rest.trim() == "(initial)";
        } else if let Some(rest) = line.strip_prefix("1 ") {
            if let Some(change) = ordinary_change(rest) {
                status.files.push(change);
            }
        } else if let Some(rest) = line.strip_prefix("2 ") {
            if let Some(change) = renamed_change(rest) {
                status.files.push(change);
            }
        } else if let Some(path) = line.strip_prefix("u ") {
            // Unmerged: `<XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>`
            // — nine fields, then the path.
            if let Some(path) = path.splitn(10, ' ').nth(9) {
                status.files.push(FileChange {
                    path: path.to_string(),
                    state: "conflicted".into(),
                    staged: false,
                });
            }
        } else if let Some(path) = line.strip_prefix("? ") {
            status.files.push(FileChange {
                path: path.to_string(),
                state: "untracked".into(),
                staged: false,
            });
        }
    }

    status.clean = status.files.is_empty();
    status
}

/// `<XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>` — the path is the rest.
fn ordinary_change(rest: &str) -> Option<FileChange> {
    let mut parts = rest.splitn(8, ' ');
    let xy = parts.next()?;
    let path = parts.nth(6)?;

    Some(FileChange {
        path: path.to_string(),
        state: state_of(xy).to_string(),
        staged: staged(xy),
    })
}

/// Renames add a score field, and the path is `<new>\t<old>`.
fn renamed_change(rest: &str) -> Option<FileChange> {
    let mut parts = rest.splitn(9, ' ');
    let xy = parts.next()?;
    let paths = parts.nth(7)?;
    let path = paths.split('\t').next().unwrap_or(paths);

    Some(FileChange {
        path: path.to_string(),
        state: state_of(xy).to_string(),
        staged: staged(xy),
    })
}

/// `X` is the index, `Y` the working tree; `.` means unchanged in that half.
fn state_of(xy: &str) -> &'static str {
    let mut chars = xy.chars();
    let index = chars.next().unwrap_or('.');
    let worktree = chars.next().unwrap_or('.');
    // Whichever half changed describes the file; the index wins when both did.
    let code = if index != '.' { index } else { worktree };

    match code {
        'A' => "added",
        'D' => "deleted",
        'R' => "renamed",
        'C' => "copied",
        'T' => "type-changed",
        'U' => "conflicted",
        _ => "modified",
    }
}

fn staged(xy: &str) -> bool {
    xy.starts_with(['M', 'A', 'D', 'R', 'C', 'T'])
}

// ---------------------------------------------------------------------------
// Running git
// ---------------------------------------------------------------------------

struct Output {
    stdout: String,
    stderr: String,
    success: bool,
}

/// Runs git in `root` and waits, with a deadline.
async fn run(root: &Path, args: &[&str], timeout: Duration) -> Result<Output, GitError> {
    let mut command = tokio::process::Command::new("git");
    command
        .current_dir(root)
        // Never inherit a pager, an editor, or a terminal prompt: all three
        // would wait for a person who is looking at a different window.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_PAGER", "cat")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    // No console window flashing up for each call. `creation_flags` is
    // tokio's own method on Windows, so no trait import is needed.
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW

    let child = command.spawn().map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => GitError::new(
            "git_missing",
            "Git is not installed, or is not on the PATH.",
            Some("Install Git and restart Fogo. Fogo drives the git you already use so your existing credentials keep working."),
        ),
        _ => GitError::new("git_failed", format!("Git could not be started: {e}"), None),
    })?;

    let finished = tokio::time::timeout(timeout, child.wait_with_output())
        .await
        .map_err(|_| {
            GitError::new(
                "timeout",
                format!("Git did not finish within {} seconds.", timeout.as_secs()),
                Some("The remote may be unreachable, or a credential helper may be waiting for input in another window."),
            )
        })?
        .map_err(|e| GitError::new("git_failed", format!("Git failed: {e}"), None))?;

    Ok(Output {
        stdout: String::from_utf8_lossy(&finished.stdout).to_string(),
        stderr: scrub(&String::from_utf8_lossy(&finished.stderr)),
        success: finished.status.success(),
    })
}

/// Turns a failed call into something a person can act on.
fn failure(output: &Output, fallback: &str) -> GitError {
    let text = output.stderr.to_lowercase();

    if text.contains("not a git repository") {
        return GitError::new(
            "not_a_repository",
            "That folder is not a git repository.",
            Some("Initialise one here, or choose a folder inside an existing repository."),
        );
    }
    if text.contains("could not read username")
        || text.contains("authentication failed")
        || text.contains("permission denied")
        || text.contains("terminal prompts disabled")
    {
        return GitError::new(
            "auth",
            "Git could not authenticate with the remote.",
            Some("Sign in with git on the command line once — Fogo uses the same credentials."),
        );
    }
    if text.contains("no upstream") || text.contains("no tracking information") {
        return GitError::new(
            "no_upstream",
            "This branch is not tracking a remote branch.",
            Some("Run `git push -u origin <branch>` once; after that Fogo can push on its own."),
        );
    }
    if text.contains("conflict") || text.contains("would be overwritten") {
        return GitError::new(
            "conflict",
            "The changes conflict with what is on the remote.",
            Some("Resolve it with git, then come back."),
        );
    }
    if text.contains("could not resolve host") || text.contains("unable to access") {
        return GitError::new(
            "network",
            "The remote could not be reached.",
            Some("Check the connection and the remote's address."),
        );
    }

    let detail = output.stderr.trim();
    GitError::new(
        "git_failed",
        if detail.is_empty() { fallback.to_string() } else { detail.to_string() },
        None,
    )
}

// ---------------------------------------------------------------------------
// The operations
// ---------------------------------------------------------------------------

/// The installed git's version, or `None` when there is none.
pub async fn version() -> Option<String> {
    let root = std::env::current_dir().ok()?;
    let output = run(&root, &["--version"], LOCAL_TIMEOUT).await.ok()?;
    output.success.then(|| output.stdout.trim().to_string())
}

/// Whether `root` is inside a work tree.
pub async fn is_repository(root: &Path) -> bool {
    match run(root, &["rev-parse", "--is-inside-work-tree"], LOCAL_TIMEOUT).await {
        Ok(output) => output.success && output.stdout.trim() == "true",
        Err(_) => false,
    }
}

pub async fn status(root: &Path) -> Result<Status, GitError> {
    let output = run(
        root,
        &[
            "-c",
            "core.quotePath=false",
            "status",
            "--porcelain=v2",
            "--branch",
        ],
        LOCAL_TIMEOUT,
    )
    .await?;

    if !output.success {
        return Err(failure(&output, "Git could not read the folder's status."));
    }
    Ok(parse_status(&output.stdout))
}

pub async fn init(root: &Path) -> Result<(), GitError> {
    // `-b main` rather than whatever the machine's default is, so a folder
    // Fogo created is not on `master` on one machine and `main` on another.
    let output = run(root, &["init", "-b", "main"], LOCAL_TIMEOUT).await?;
    if !output.success {
        return Err(failure(&output, "Git could not create a repository here."));
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitOutcome {
    /// The short hash of what was written.
    pub commit: String,
    pub files: usize,
}

/// Stages everything under `root` and commits it.
///
/// Everything, not a chosen subset: the folder is Fogo's own output, and a
/// commit of half of it would be a collection that does not describe itself.
pub async fn commit(root: &Path, message: &str) -> Result<CommitOutcome, GitError> {
    let message = message.trim();
    if message.is_empty() {
        return Err(GitError::new(
            "empty_message",
            "A commit needs a message.",
            Some("Say what changed — the next person reading the history is usually you."),
        ));
    }

    let before = status(root).await?;
    if before.clean {
        return Err(GitError::new(
            "nothing_to_commit",
            "There is nothing to commit — the folder matches the last commit.",
            Some("Save the collection to the folder first if you have changed it in Fogo."),
        ));
    }

    let staged = run(root, &["add", "--all", "--", "."], LOCAL_TIMEOUT).await?;
    if !staged.success {
        return Err(failure(&staged, "Git could not stage the changes."));
    }

    // `--` before the message is not possible here; `-m` takes it as one
    // argument, which is what keeps a message starting with a dash safe.
    let output = run(root, &["commit", "-m", message], LOCAL_TIMEOUT).await?;
    if !output.success {
        return Err(failure(&output, "Git could not commit."));
    }

    let hash = run(root, &["rev-parse", "--short", "HEAD"], LOCAL_TIMEOUT).await?;

    Ok(CommitOutcome {
        commit: hash.stdout.trim().to_string(),
        files: before.files.len(),
    })
}

/// The working-tree diff, for one file or for everything.
pub async fn diff(root: &Path, file: Option<&str>) -> Result<String, GitError> {
    let mut args = vec!["-c", "core.quotePath=false", "diff", "HEAD"];
    if file.is_some() {
        args.push("--");
    }
    if let Some(file) = file {
        args.push(file);
    }

    let output = run(root, &args, LOCAL_TIMEOUT).await?;
    if !output.success {
        // Before the first commit there is no HEAD to diff against; showing
        // the untracked files as new is more useful than an error.
        let fallback = run(
            root,
            &["-c", "core.quotePath=false", "diff", "--no-index", "--", "/dev/null", file.unwrap_or(".")],
            LOCAL_TIMEOUT,
        )
        .await;
        if let Ok(fallback) = fallback {
            if !fallback.stdout.is_empty() {
                return Ok(fallback.stdout);
            }
        }
        return Err(failure(&output, "Git could not produce a diff."));
    }

    Ok(output.stdout)
}

/// The `origin` URL, with any credential in it removed.
///
/// `None` when the folder has no remote, which is the state a freshly
/// initialised repository is in and the one the GitHub steps exist for.
pub async fn remote(root: &Path) -> Option<String> {
    let output = run(root, &["remote", "get-url", "origin"], LOCAL_TIMEOUT)
        .await
        .ok()?;
    if !output.success {
        return None;
    }
    let url = output.stdout.trim();
    (!url.is_empty()).then(|| scrub(url))
}

/// Points `origin` at a repository, adding it or moving it.
pub async fn set_remote(root: &Path, url: &str) -> Result<(), GitError> {
    let url = url.trim();
    if url.is_empty() {
        return Err(GitError::new(
            "empty_remote",
            "No repository address was given.",
            Some("Paste the URL GitHub shows on the repository page."),
        ));
    }
    // A URL is not an option, but it starts with a dash often enough in a
    // typo that letting git parse it as one is worth preventing.
    if url.starts_with('-') {
        return Err(GitError::new(
            "invalid_remote",
            "That does not look like a repository address.",
            Some("It should start with https:// or git@."),
        ));
    }

    // `set-url` when one already exists, `add` when it does not: `add` fails
    // on an existing remote, and failing to connect because you connected
    // once before would be a strange thing to be told.
    let existing = run(root, &["remote", "get-url", "origin"], LOCAL_TIMEOUT).await?;
    let args: Vec<&str> = if existing.success {
        vec!["remote", "set-url", "origin", url]
    } else {
        vec!["remote", "add", "origin", url]
    };

    let output = run(root, &args, LOCAL_TIMEOUT).await?;
    if !output.success {
        return Err(failure(&output, "Git could not set the remote."));
    }
    Ok(())
}

/// The first push: sends the branch and makes it track `origin`.
///
/// Separate from [`push`] because it is the one that needs `-u`, and because
/// this is the step that either works or tells someone their repository does
/// not exist yet — which is the most common way connecting to GitHub fails.
pub async fn push_upstream(root: &Path) -> Result<String, GitError> {
    let status = status(root).await?;
    if status.unborn {
        return Err(GitError::new(
            "nothing_committed",
            "There is nothing to push yet — this repository has no commits.",
            Some("Save a collection to the folder and commit it first."),
        ));
    }
    let branch = if status.branch.is_empty() { "main" } else { &status.branch };

    let output = run(root, &["push", "-u", "origin", branch], NETWORK_TIMEOUT).await?;
    if !output.success {
        let text = output.stderr.to_lowercase();
        if text.contains("repository not found") || text.contains("does not appear to be a git repository") {
            return Err(GitError::new(
                "no_such_repository",
                "The remote repository was not found.",
                Some("Create it on GitHub first — empty, with no README — then try again."),
            ));
        }
        return Err(failure(&output, "Git could not push."));
    }

    let said = if output.stdout.trim().is_empty() {
        output.stderr.trim()
    } else {
        output.stdout.trim()
    };
    Ok(scrub(said))
}

pub async fn pull(root: &Path) -> Result<String, GitError> {
    // `--ff-only` on purpose: a merge commit created by a tool the user is not
    // watching is how a repository ends up in a state nobody understands.
    let output = run(root, &["pull", "--ff-only"], NETWORK_TIMEOUT).await?;
    if !output.success {
        let text = output.stderr.to_lowercase();
        if text.contains("not possible to fast-forward") || text.contains("diverging") {
            return Err(GitError::new(
                "diverged",
                "The folder and the remote have both changed.",
                Some("Fogo only fast-forwards. Merge or rebase with git, then come back."),
            ));
        }
        return Err(failure(&output, "Git could not pull."));
    }
    Ok(scrub(output.stdout.trim()))
}

pub async fn push(root: &Path) -> Result<String, GitError> {
    let output = run(root, &["push"], NETWORK_TIMEOUT).await?;
    if !output.success {
        return Err(failure(&output, "Git could not push."));
    }
    // Git writes push progress to stderr even when it works.
    let said = if output.stdout.trim().is_empty() {
        output.stderr.trim()
    } else {
        output.stdout.trim()
    };
    Ok(scrub(said))
}

#[cfg(test)]
mod tests {
    use super::*;

    // -----------------------------------------------------------------------
    // Scrubbing
    // -----------------------------------------------------------------------

    #[test]
    fn a_token_in_a_remote_url_is_removed() {
        assert_eq!(
            scrub("remote: https://barbosa:ghp_secret123@github.com/x/y.git failed"),
            "remote: https://***@github.com/x/y.git failed",
        );
    }

    #[test]
    fn a_url_without_credentials_is_untouched() {
        assert_eq!(
            scrub("fatal: unable to access https://github.com/x/y.git"),
            "fatal: unable to access https://github.com/x/y.git",
        );
    }

    #[test]
    fn every_url_in_a_message_is_scrubbed() {
        let scrubbed = scrub("https://a:b@x.com/1 and https://c:d@y.com/2");
        assert!(!scrubbed.contains("b@"));
        assert!(!scrubbed.contains("d@"));
        assert_eq!(scrubbed, "https://***@x.com/1 and https://***@y.com/2");
    }

    #[test]
    fn text_with_no_url_survives_intact() {
        assert_eq!(scrub("nothing to commit, working tree clean"), "nothing to commit, working tree clean");
        assert_eq!(scrub(""), "");
    }

    #[test]
    fn an_at_sign_that_is_not_a_credential_is_left_alone() {
        assert_eq!(scrub("mailto is user@example.com"), "mailto is user@example.com");
    }

    // -----------------------------------------------------------------------
    // Status
    // -----------------------------------------------------------------------

    const TYPICAL: &str = "\
# branch.oid fb9377710608e628fb9b76c72dd5f572b91be5ac
# branch.head main
# branch.upstream origin/main
# branch.ab +2 -1
1 .M N... 100644 100644 100644 21c79e06 21c79e06 01-ping.json
1 M. N... 100644 100644 100644 a424bf00 a424bf00 fogo.json
? 03-new-request.json
";

    #[test]
    fn reads_the_branch_and_how_far_it_has_drifted() {
        let status = parse_status(TYPICAL);
        assert_eq!(status.branch, "main");
        assert_eq!(status.upstream.as_deref(), Some("origin/main"));
        assert_eq!(status.ahead, 2);
        assert_eq!(status.behind, 1);
        assert!(!status.clean);
        assert!(!status.unborn);
    }

    #[test]
    fn reads_each_changed_file_and_whether_it_is_staged() {
        let files = parse_status(TYPICAL).files;
        assert_eq!(files.len(), 3);

        assert_eq!(files[0].path, "01-ping.json");
        assert_eq!(files[0].state, "modified");
        assert!(!files[0].staged, "`.M` is a working-tree change");

        assert_eq!(files[1].path, "fogo.json");
        assert!(files[1].staged, "`M.` is already in the index");

        assert_eq!(files[2].path, "03-new-request.json");
        assert_eq!(files[2].state, "untracked");
    }

    #[test]
    fn a_clean_folder_says_so() {
        let status = parse_status("# branch.oid abc\n# branch.head main\n");
        assert!(status.clean);
        assert!(status.files.is_empty());
    }

    #[test]
    fn a_repository_with_no_commits_yet_is_recognised() {
        let status = parse_status("# branch.oid (initial)\n# branch.head main\n");
        assert!(status.unborn);
        assert_eq!(status.branch, "main");
    }

    #[test]
    fn a_branch_with_no_upstream_has_none() {
        let status = parse_status("# branch.oid abc\n# branch.head feature\n");
        assert_eq!(status.upstream, None);
        assert_eq!(status.ahead, 0);
        assert_eq!(status.behind, 0);
    }

    #[test]
    fn reads_the_states_git_reports() {
        let stdout = "\
1 A. N... 000000 100644 100644 0000000 abc123 added.json
1 .D N... 100644 100644 000000 abc123 abc123 gone.json
1 .T N... 100644 100644 120000 abc123 abc123 link.json
";
        let files = parse_status(stdout).files;
        assert_eq!(files[0].state, "added");
        assert_eq!(files[1].state, "deleted");
        assert_eq!(files[2].state, "type-changed");
    }

    #[test]
    fn a_renamed_file_reports_its_new_name() {
        // The `2` record adds a score field, and the path is `new<TAB>old`.
        let stdout =
            "2 R. N... 100644 100644 100644 abc123 abc123 R100 02-create-user.json\t01-create.json\n";
        let files = parse_status(stdout).files;

        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "02-create-user.json");
        assert_eq!(files[0].state, "renamed");
        assert!(files[0].staged);
    }

    #[test]
    fn a_conflicted_file_is_reported_as_one() {
        let stdout =
            "u UU N... 100644 100644 100644 100644 abc abc abc fogo.json\n";
        let files = parse_status(stdout).files;
        assert_eq!(files.len(), 1);
        assert_eq!(files[0].state, "conflicted");
        assert_eq!(files[0].path, "fogo.json");
    }

    #[test]
    fn a_name_with_spaces_and_accents_survives() {
        // `core.quotePath=false` is what makes this true, and a Portuguese
        // collection name makes it matter immediately.
        let stdout = "1 .M N... 100644 100644 100644 abc abc pedido equivalência.json\n";
        let files = parse_status(stdout).files;

        assert_eq!(files.len(), 1);
        assert_eq!(files[0].path, "pedido equivalência.json");
    }

    #[test]
    fn a_detached_head_is_reported_in_gits_own_words() {
        let status = parse_status("# branch.oid abc\n# branch.head (detached)\n");
        assert_eq!(status.branch, "(detached)");
    }

    #[test]
    fn output_it_does_not_understand_is_ignored_rather_than_guessed_at() {
        let status = parse_status("# something.new value\n! ignored.json\ngarbage\n");
        assert!(status.clean, "an ignored file is not a change to commit");
        assert_eq!(status.branch, "");
    }

    #[test]
    fn empty_output_is_a_clean_status() {
        let status = parse_status("");
        assert!(status.clean);
        assert_eq!(status, Status { clean: true, ..Default::default() });
    }
}
