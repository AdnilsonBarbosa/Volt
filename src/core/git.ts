/**
 * Git, for the folder every collection is written into.
 *
 * **One repository, not one per collection.** A team keeps its API collections
 * together; a repository each would mean a remote each, a clone each and a
 * README each. So git works on the collections folder — the one in
 * Settings → Data — and every collection saved there is in it.
 *
 * Fogo does not implement git. It drives the one already installed, so the
 * credential helper, SSH agent and second factor already set up keep working.
 * Every call takes the configured root; empty means the platform default,
 * resolved in Rust so there is one answer to where collections live.
 */
import { invoke } from "@tauri-apps/api/core";

/** What a failure was, so the interface can offer the right way out. */
export interface GitError {
  /** `git_missing`, `not_a_repository`, `auth`, `no_upstream`, `diverged`,
   *  `no_such_repository`, `nothing_committed`, `nothing_to_commit`, … */
  kind: string;
  message: string;
  hint: string | null;
}

export interface FileChange {
  path: string;
  /** `modified`, `added`, `deleted`, `renamed`, `untracked`, `conflicted`, … */
  state: string;
  staged: boolean;
}

export interface GitStatus {
  branch: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  files: FileChange[];
  clean: boolean;
  /** True before the first commit, when there is no HEAD yet. */
  unborn: boolean;
}

/** Everything the git screen needs, in one round trip. */
export interface GitOverview {
  /** The folder git is working on. */
  root: string;
  /** False when nothing has ever been written there. */
  exists: boolean;
  repository: boolean;
  /** The `origin` URL with any credential removed; null when there is none. */
  remote: string | null;
  /** Null when the folder is not a repository yet. */
  status: GitStatus | null;
}

export interface CommitOutcome {
  commit: string;
  files: number;
}

/** The installed git's version, or null when there is none. */
export const gitVersion = () => invoke<string | null>("git_version");

export const gitOverview = (root: string) => invoke<GitOverview>("git_overview", { root });

export const gitInit = (root: string) => invoke<void>("git_init", { root });

export const gitCommit = (root: string, message: string) =>
  invoke<CommitOutcome>("git_commit", { root, message });

/** The working-tree diff — one file, or everything when `file` is null. */
export const gitDiff = (root: string, file: string | null = null) =>
  invoke<string>("git_diff", { root, file });

export const gitPull = (root: string) => invoke<string>("git_pull", { root });

export const gitPush = (root: string) => invoke<string>("git_push", { root });

/** Points the folder at a repository — the GitHub step Fogo can do itself. */
export const gitSetRemote = (root: string, url: string) =>
  invoke<void>("git_set_remote", { root, url });

/** The first push: sends the branch and makes it track the remote. */
export const gitPushUpstream = (root: string) => invoke<string>("git_push_upstream", { root });

/**
 * Whatever came back from a rejected git command, as a `GitError`.
 *
 * Tauri hands a rejected command's error through as the serialised value, but
 * a failure inside the bridge itself arrives as something else entirely, and
 * the screen should not have to care which.
 */
export function asGitError(error: unknown): GitError {
  if (typeof error === "object" && error !== null && "kind" in error && "message" in error) {
    const candidate = error as Record<string, unknown>;
    return {
      kind: String(candidate.kind),
      message: String(candidate.message),
      hint: typeof candidate.hint === "string" ? candidate.hint : null,
    };
  }
  return {
    kind: "unknown",
    message: error instanceof Error ? error.message : String(error),
    hint: null,
  };
}

/** How a changed file reads in the list. */
export const STATE_LABELS: Record<string, string> = {
  modified: "modified",
  added: "added",
  deleted: "deleted",
  renamed: "renamed",
  copied: "copied",
  untracked: "new",
  conflicted: "conflicted",
  "type-changed": "type changed",
};

/**
 * How far ahead or behind the remote this branch is, in a sentence.
 *
 * Returns null when there is nothing to say, so the caller renders nothing
 * rather than "0 ahead, 0 behind".
 */
export function describeDrift(status: GitStatus): string | null {
  if (!status.upstream) return null;

  const parts: string[] = [];
  if (status.ahead > 0) parts.push(`${status.ahead} to push`);
  if (status.behind > 0) parts.push(`${status.behind} to pull`);
  return parts.length > 0 ? parts.join(", ") : null;
}

/**
 * Which step of connecting to GitHub the folder is on.
 *
 * The screen walks through these in order, so someone who has never done it
 * can see where they are rather than being shown every option at once.
 */
export type ConnectStep = "folder" | "repository" | "commit" | "remote" | "push" | "connected";

export function connectStep(overview: GitOverview | null): ConnectStep {
  if (!overview || !overview.exists) return "folder";
  if (!overview.repository) return "repository";

  const status = overview.status;
  if (status?.unborn) return "commit";
  if (!overview.remote) return "remote";
  if (!status?.upstream) return "push";
  return "connected";
}

/**
 * A GitHub URL, tidied.
 *
 * People paste the address bar, which is the repository page and not the
 * clone URL. Both work with git over HTTPS, but `.git` is what GitHub itself
 * shows and what everyone recognises.
 */
export function tidyRemoteUrl(input: string): string {
  const url = input.trim().replace(/\/+$/, "");
  if (url === "") return "";
  if (url.startsWith("git@") || url.endsWith(".git")) return url;
  return /^https?:\/\/[^/]+\/[^/]+\/[^/]+$/.test(url) ? `${url}.git` : url;
}
