//! Git, against a real repository in a temporary directory.
//!
//! The status parser has thorough unit tests of its own; what these prove is
//! the part that only a real `git` can answer — that the commands are shaped
//! correctly, that a commit lands, and that the failures Volt claims to
//! recognise are the ones git actually produces.
//!
//! Skipped, loudly, when git is not installed: a suite that silently passes
//! because it tested nothing is worse than one that says it could not run.

use std::path::{Path, PathBuf};
use std::process::Command;
use volt_lib::git;

/// A directory removed when the test ends.
struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        use std::sync::atomic::{AtomicU32, Ordering};
        static COUNTER: AtomicU32 = AtomicU32::new(0);

        let path = std::env::temp_dir().join(format!(
            "volt-git-{}-{}-{label}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&path).expect("temp dir");
        TempDir(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        // Git marks objects read-only on Windows, which stops a plain remove.
        let _ = Command::new("cmd")
            .args(["/C", "rmdir", "/S", "/Q", &self.0.to_string_lossy()])
            .output();
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn git_available() -> bool {
    Command::new("git")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Runs git directly, for arranging a test's starting point.
fn run(root: &Path, args: &[&str]) {
    let output = Command::new("git")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap_or_else(|e| panic!("git {args:?}: {e}"));
    assert!(
        output.status.success(),
        "git {args:?} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

/// A repository with one commit in it, and an identity so commits are possible.
fn repository(label: &str) -> TempDir {
    let dir = TempDir::new(label);
    run(dir.path(), &["init", "-b", "main"]);
    run(dir.path(), &["config", "user.email", "test@volt.local"]);
    run(dir.path(), &["config", "user.name", "Volt Test"]);
    run(dir.path(), &["config", "commit.gpgsign", "false"]);

    std::fs::write(dir.path().join("volt.json"), "{\"name\":\"Test API\"}\n").unwrap();
    run(dir.path(), &["add", "--all"]);
    run(dir.path(), &["commit", "-m", "first"]);

    dir
}

macro_rules! needs_git {
    () => {
        if !git_available() {
            eprintln!("SKIPPED: git is not installed");
            return;
        }
    };
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

#[tokio::test]
async fn reports_the_installed_git() {
    needs_git!();
    let version = git::version().await.expect("a version");
    assert!(version.starts_with("git version"), "got {version}");
}

#[tokio::test]
async fn tells_a_repository_from_a_plain_folder() {
    needs_git!();
    let repo = repository("isrepo");
    let plain = TempDir::new("plain");

    assert!(git::is_repository(repo.path()).await);
    assert!(!git::is_repository(plain.path()).await);
}

#[tokio::test]
async fn a_folder_that_is_not_a_repository_says_so() {
    needs_git!();
    let plain = TempDir::new("notrepo");

    let error = git::status(plain.path()).await.unwrap_err();
    assert_eq!(error.kind, "not_a_repository");
    assert!(error.hint.is_some(), "and offers a way forward");
}

#[tokio::test]
async fn a_fresh_commit_leaves_a_clean_status() {
    needs_git!();
    let repo = repository("clean");

    let status = git::status(repo.path()).await.unwrap();
    assert!(status.clean);
    assert_eq!(status.branch, "main");
    assert!(status.files.is_empty());
    assert!(!status.unborn);
}

#[tokio::test]
async fn sees_a_changed_file_and_a_new_one() {
    needs_git!();
    let repo = repository("changed");

    std::fs::write(repo.path().join("volt.json"), "{\"name\":\"Renamed\"}\n").unwrap();
    std::fs::write(repo.path().join("01-ping.json"), "{\"name\":\"Ping\"}\n").unwrap();

    let status = git::status(repo.path()).await.unwrap();
    assert!(!status.clean);

    let by_path = |name: &str| status.files.iter().find(|f| f.path == name).cloned();
    assert_eq!(by_path("volt.json").unwrap().state, "modified");
    assert_eq!(by_path("01-ping.json").unwrap().state, "untracked");
}

#[tokio::test]
async fn a_repository_with_no_commits_is_reported_as_unborn() {
    needs_git!();
    let dir = TempDir::new("unborn");
    git::init(dir.path()).await.unwrap();

    let status = git::status(dir.path()).await.unwrap();
    assert!(status.unborn);
    assert_eq!(status.branch, "main", "initialised on main, not on whatever the machine defaults to");
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

#[tokio::test]
async fn initialises_a_repository_in_a_plain_folder() {
    needs_git!();
    let dir = TempDir::new("init");

    assert!(!git::is_repository(dir.path()).await);
    git::init(dir.path()).await.unwrap();
    assert!(git::is_repository(dir.path()).await);
}

#[tokio::test]
async fn commits_everything_that_changed() {
    needs_git!();
    let repo = repository("commit");
    std::fs::write(repo.path().join("01-ping.json"), "{\"name\":\"Ping\"}\n").unwrap();
    std::fs::write(repo.path().join("volt.json"), "{\"name\":\"Changed\"}\n").unwrap();

    let outcome = git::commit(repo.path(), "Add ping").await.unwrap();

    assert_eq!(outcome.files, 2);
    assert!(!outcome.commit.is_empty());
    assert!(git::status(repo.path()).await.unwrap().clean);
}

#[tokio::test]
async fn refuses_a_commit_with_no_message() {
    needs_git!();
    let repo = repository("nomessage");
    std::fs::write(repo.path().join("x.json"), "{}\n").unwrap();

    let error = git::commit(repo.path(), "   ").await.unwrap_err();
    assert_eq!(error.kind, "empty_message");
}

#[tokio::test]
async fn refuses_a_commit_when_nothing_changed() {
    needs_git!();
    let repo = repository("nochange");

    let error = git::commit(repo.path(), "Nothing").await.unwrap_err();
    assert_eq!(error.kind, "nothing_to_commit");
}

#[tokio::test]
async fn a_message_starting_with_a_dash_is_a_message_and_not_an_option() {
    needs_git!();
    let repo = repository("dash");
    std::fs::write(repo.path().join("x.json"), "{}\n").unwrap();

    git::commit(repo.path(), "--amend is not what this means").await.unwrap();

    let log = Command::new("git")
        .current_dir(repo.path())
        .args(["log", "-1", "--pretty=%s"])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8_lossy(&log.stdout).trim(),
        "--amend is not what this means"
    );
}

#[tokio::test]
async fn a_file_with_an_accented_name_commits_and_reads_back() {
    needs_git!();
    let repo = repository("accents");
    std::fs::write(repo.path().join("pedido-equivalência.json"), "{}\n").unwrap();

    let status = git::status(repo.path()).await.unwrap();
    assert_eq!(
        status.files[0].path, "pedido-equivalência.json",
        "core.quotePath=false is what keeps this readable"
    );

    git::commit(repo.path(), "Add it").await.unwrap();
    assert!(git::status(repo.path()).await.unwrap().clean);
}

// ---------------------------------------------------------------------------
// Diffs
// ---------------------------------------------------------------------------

#[tokio::test]
async fn shows_what_changed_in_a_file() {
    needs_git!();
    let repo = repository("diff");
    std::fs::write(repo.path().join("volt.json"), "{\"name\":\"Changed API\"}\n").unwrap();

    let diff = git::diff(repo.path(), Some("volt.json")).await.unwrap();

    assert!(diff.contains("-{\"name\":\"Test API\"}"), "got {diff}");
    assert!(diff.contains("+{\"name\":\"Changed API\"}"), "got {diff}");
}

#[tokio::test]
async fn a_clean_file_has_an_empty_diff() {
    needs_git!();
    let repo = repository("cleandiff");
    assert_eq!(git::diff(repo.path(), None).await.unwrap().trim(), "");
}

// ---------------------------------------------------------------------------
// The network operations, without a network
// ---------------------------------------------------------------------------

#[tokio::test]
async fn pushing_without_a_remote_explains_itself() {
    needs_git!();
    let repo = repository("noremote");

    let error = git::push(repo.path()).await.unwrap_err();
    // Whatever git calls it, Volt must not present a raw git error.
    assert!(
        matches!(error.kind.as_str(), "no_upstream" | "git_failed" | "network"),
        "got {error:?}"
    );
    assert!(!error.message.is_empty());
}

#[tokio::test]
async fn pulling_without_a_remote_explains_itself() {
    needs_git!();
    let repo = repository("nopull");

    let error = git::pull(repo.path()).await.unwrap_err();
    assert!(!error.message.is_empty());
    assert_ne!(error.kind, "");
}

#[tokio::test]
async fn a_credential_in_a_remote_url_never_reaches_the_message() {
    needs_git!();
    let repo = repository("secret");
    run(
        repo.path(),
        &["remote", "add", "origin", "https://volt:ghp_supersecret@example.invalid/x.git"],
    );

    let error = git::push(repo.path()).await.unwrap_err();

    let printed = format!("{} {}", error.message, error.hint.unwrap_or_default());
    assert!(!printed.contains("ghp_supersecret"), "got {printed}");
}

// ---------------------------------------------------------------------------
// Connecting to a remote
// ---------------------------------------------------------------------------

#[tokio::test]
async fn a_fresh_repository_has_no_remote() {
    needs_git!();
    let repo = repository("noremote2");
    assert_eq!(git::remote(repo.path()).await, None);
}

#[tokio::test]
async fn setting_the_remote_points_origin_at_it() {
    needs_git!();
    let repo = repository("setremote");

    git::set_remote(repo.path(), "https://github.com/volt/api.git").await.unwrap();

    assert_eq!(
        git::remote(repo.path()).await.as_deref(),
        Some("https://github.com/volt/api.git")
    );
}

#[tokio::test]
async fn setting_it_twice_moves_it_rather_than_failing() {
    // `git remote add` refuses an existing remote, and being told you cannot
    // connect because you connected once before would be a strange thing.
    needs_git!();
    let repo = repository("moveremote");

    git::set_remote(repo.path(), "https://github.com/volt/old.git").await.unwrap();
    git::set_remote(repo.path(), "https://github.com/volt/new.git").await.unwrap();

    assert_eq!(
        git::remote(repo.path()).await.as_deref(),
        Some("https://github.com/volt/new.git")
    );
}

#[tokio::test]
async fn a_credential_in_the_remote_is_never_shown_back() {
    needs_git!();
    let repo = repository("hiddenremote");
    git::set_remote(repo.path(), "https://volt:ghp_secret@github.com/volt/api.git")
        .await
        .unwrap();

    let shown = git::remote(repo.path()).await.unwrap();

    assert!(!shown.contains("ghp_secret"), "got {shown}");
    assert_eq!(shown, "https://***@github.com/volt/api.git");
}

#[tokio::test]
async fn an_empty_remote_address_is_refused() {
    needs_git!();
    let repo = repository("emptyremote");

    let error = git::set_remote(repo.path(), "   ").await.unwrap_err();
    assert_eq!(error.kind, "empty_remote");
}

#[tokio::test]
async fn an_address_that_starts_like_an_option_is_refused() {
    needs_git!();
    let repo = repository("dashremote");

    let error = git::set_remote(repo.path(), "--upload-pack=evil").await.unwrap_err();
    assert_eq!(error.kind, "invalid_remote");
}

#[tokio::test]
async fn pushing_a_repository_with_no_commits_says_what_is_missing() {
    needs_git!();
    let dir = TempDir::new("unbornpush");
    git::init(dir.path()).await.unwrap();
    git::set_remote(dir.path(), "https://github.com/volt/api.git").await.unwrap();

    let error = git::push_upstream(dir.path()).await.unwrap_err();

    assert_eq!(error.kind, "nothing_committed");
    assert!(error.hint.unwrap().contains("commit"));
}

#[tokio::test]
async fn pushing_to_a_repository_that_does_not_exist_says_so() {
    needs_git!();
    let repo = repository("missingrepo");
    // A host that resolves to nothing, so this never leaves the machine.
    git::set_remote(repo.path(), "https://example.invalid/volt/api.git").await.unwrap();

    let error = git::push_upstream(repo.path()).await.unwrap_err();

    // Whatever git called it, the message must be actionable.
    assert!(!error.message.is_empty());
    assert!(
        matches!(error.kind.as_str(), "no_such_repository" | "network" | "auth" | "git_failed"),
        "got {error:?}"
    );
}
