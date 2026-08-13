import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Check, GitCommitVertical, RefreshCw, X } from "lucide-react";
import { Button } from "../ui/Button";
import { VirtualCodeView } from "../ui/VirtualCodeView";
import { useLibraryStore } from "../../store/libraryStore";
import { useSettingsStore } from "../../store/settingsStore";
import { notify } from "../../core/notify";
import {
  asGitError,
  connectStep,
  describeDrift,
  gitCommit,
  gitDiff,
  gitInit,
  gitOverview,
  gitPull,
  gitPush,
  gitPushUpstream,
  gitSetRemote,
  gitVersion,
  STATE_LABELS,
  tidyRemoteUrl,
  type ConnectStep,
  type GitError,
  type GitOverview,
} from "../../core/git";

/**
 * Git for the collections folder.
 *
 * **One repository for everything**, not one per collection. That is the point
 * of it: a team keeps its API collections together, and a repository each
 * would mean a remote each and a clone each.
 *
 * The screen is built around the sequence someone who has never connected a
 * folder to GitHub actually goes through, one step at a time, rather than
 * showing every control at once and leaving them to work out the order.
 */

const STEPS: { id: ConnectStep; label: string }[] = [
  { id: "folder", label: "Save a collection" },
  { id: "repository", label: "Create the repository" },
  { id: "commit", label: "First commit" },
  { id: "remote", label: "Connect to GitHub" },
  { id: "push", label: "First push" },
];

export function GitScreen() {
  const close = useLibraryStore((s) => s.closeGit);
  const collections = useLibraryStore((s) => s.tree.collections);
  const save = useLibraryStore((s) => s.exportCollectionToFolder);
  const root = useSettingsStore((s) => s.collectionsRoot);

  const [installed, setInstalled] = useState<boolean | null>(null);
  const [overview, setOverview] = useState<GitOverview | null>(null);
  const [statusError, setStatusError] = useState<GitError | null>(null);
  const [actionError, setActionError] = useState<GitError | null>(null);
  const error = actionError ?? statusError;

  const [message, setMessage] = useState("");
  const [remoteUrl, setRemoteUrl] = useState("");
  const [diff, setDiff] = useState<{ file: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    gitVersion()
      .then((version) => setInstalled(version !== null))
      .catch(() => setInstalled(false));
  }, []);

  const refresh = useCallback(() => {
    gitOverview(root)
      .then((next) => {
        setOverview(next);
        setStatusError(null);
      })
      .catch((e) => {
        setOverview(null);
        setStatusError(asGitError(e));
      });
  }, [root]);

  useEffect(refresh, [refresh]);

  /**
   * Runs one operation.
   *
   * The refresh afterwards must not clear what just failed, so the two errors
   * are kept apart — a rejected push used to flash and vanish.
   */
  const perform = async (label: string, action: () => Promise<string | void>) => {
    setBusy(label);
    setActionError(null);
    try {
      const said = await action();
      const text = typeof said === "string" ? said.trim() : "";
      notify(text === "" ? `${label} finished` : text, "success");
      return true;
    } catch (e) {
      setActionError(asGitError(e));
      return false;
    } finally {
      setBusy(null);
      refresh();
    }
  };

  const commit = async () => {
    const ok = await perform("Commit", async () => {
      const outcome = await gitCommit(root, message);
      return `Committed ${outcome.files} file${outcome.files === 1 ? "" : "s"} as ${outcome.commit}`;
    });
    if (ok) {
      setMessage("");
      setDiff(null);
    }
  };

  const connect = async () => {
    const url = tidyRemoteUrl(remoteUrl);
    const ok = await perform("Connect", async () => {
      await gitSetRemote(root, url);
      return `Connected to ${url}`;
    });
    if (ok) setRemoteUrl("");
  };

  const showDiff = async (file: string) => {
    if (diff?.file === file) {
      setDiff(null);
      return;
    }
    try {
      const text = await gitDiff(root, file);
      setDiff({ file, text: text.trim() === "" ? "No changes to show for this file." : text });
    } catch (e) {
      setActionError(asGitError(e));
    }
  };

  const step = connectStep(overview);
  const status = overview?.status ?? null;
  const drift = status ? describeDrift(status) : null;
  const reached = STEPS.findIndex((s) => s.id === step);

  return (
    <div className="collset">
      <div className="enveditor-head">
        <div className="enveditor-title">
          <span className="meta-label">Collections folder</span>
          <h2 className="enveditor-name">Git</h2>
        </div>
        <div className="enveditor-actions">
          <button className="git-refresh" onClick={refresh} title="Refresh" aria-label="Refresh git status">
            <RefreshCw size={14} />
          </button>
          <button className="enveditor-close" onClick={close} title="Close" aria-label="Close git">
            <X size={14} />
          </button>
        </div>
      </div>

      <div className="collset-body">
        {installed === false ? (
          <p className="collset-failed">
            Git is not installed, or is not on this machine&rsquo;s PATH. Volt drives the git you
            already use so your existing credentials keep working — install it and restart Volt.
          </p>
        ) : (
          <>
            <p className="collset-note">
              Every collection saved to a folder goes into this one directory, and it is a single
              repository — not one per collection. Volt writes the files; git is the one you already
              have, with the credentials you already use.
            </p>

            {overview && (
              <div className="git-folder">
                <span className="git-folder-path" title={overview.root}>
                  {overview.root}
                </span>
                {overview.remote && <span className="git-upstream">→ {overview.remote}</span>}
              </div>
            )}

            {/* Where you are, so the order is visible rather than inferred. */}
            {step !== "connected" && (
              <ol className="git-steps">
                {STEPS.map((entry, index) => (
                  <li
                    key={entry.id}
                    className={`git-step ${
                      index < reached ? "git-step-done" : index === reached ? "git-step-now" : ""
                    }`}
                  >
                    <span className="git-step-mark">
                      {index < reached ? <Check size={11} /> : index + 1}
                    </span>
                    {entry.label}
                  </li>
                ))}
              </ol>
            )}

            {error && (
              <div className="collset-failed">
                <p>{error.message}</p>
                {error.hint && <p className="git-hint">{error.hint}</p>}
              </div>
            )}

            <StepBody
              step={step}
              overview={overview}
              busy={busy}
              collections={collections.length}
              remoteUrl={remoteUrl}
              setRemoteUrl={setRemoteUrl}
              onSaveFirst={() => {
                const first = collections[0];
                if (first) void save(first.id);
              }}
              onInit={() => void perform("Create", () => gitInit(root))}
              onConnect={() => void connect()}
              onFirstPush={() => void perform("Push", () => gitPushUpstream(root))}
            />

            {status && !status.clean && (
              <>
                <h3 className="collset-section">Changes</h3>
                <ul className="git-files">
                  {status.files.map((file) => (
                    <li key={file.path} className={`git-file git-file-${file.state}`}>
                      <button className="git-file-name" onClick={() => void showDiff(file.path)}>
                        {file.path}
                      </button>
                      <span className="git-file-state">
                        {STATE_LABELS[file.state] ?? file.state}
                      </span>
                    </li>
                  ))}
                </ul>

                {diff && (
                  <div className="git-diff">
                    <div className="git-diff-head">{diff.file}</div>
                    <div className="git-diff-body">
                      <VirtualCodeView text={diff.text} language="text" />
                    </div>
                  </div>
                )}

                <div className="git-commit">
                  <input
                    className="input"
                    value={message}
                    placeholder="What changed?"
                    aria-label="Commit message"
                    onChange={(e) => setMessage(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && message.trim() !== "") void commit();
                    }}
                  />
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy !== null || message.trim() === ""}
                    onClick={() => void commit()}
                  >
                    <GitCommitVertical size={12} />
                    {busy === "Commit" ? "Committing…" : "Commit"}
                  </Button>
                </div>
              </>
            )}

            {status && (
              <>
                <h3 className="collset-section">Branch</h3>
                <div className="git-branch">
                  <span className="git-branch-name">
                    {status.branch || "(no commits yet)"}
                  </span>
                  {status.upstream && <span className="git-upstream">↔ {status.upstream}</span>}
                  {drift && <span className="git-drift">{drift}</span>}
                  {status.clean && <span className="git-clean">nothing to commit</span>}
                </div>

                {status.upstream && (
                  <div className="git-actions">
                    <Button
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void perform("Pull", () => gitPull(root))}
                    >
                      <ArrowDown size={12} />
                      {busy === "Pull" ? "Pulling…" : "Pull"}
                    </Button>
                    <Button
                      size="sm"
                      disabled={busy !== null}
                      onClick={() => void perform("Push", () => gitPush(root))}
                    >
                      <ArrowUp size={12} />
                      {busy === "Push" ? "Pushing…" : "Push"}
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The one thing to do next.
 *
 * Written for someone who has never connected a folder to GitHub: each step
 * says what it is for, and the commands are shown so the same thing can be
 * done by hand — nothing here is magic Volt is hiding.
 */
function StepBody({
  step,
  overview,
  busy,
  collections,
  remoteUrl,
  setRemoteUrl,
  onSaveFirst,
  onInit,
  onConnect,
  onFirstPush,
}: {
  step: ConnectStep;
  overview: GitOverview | null;
  busy: string | null;
  collections: number;
  remoteUrl: string;
  setRemoteUrl: (value: string) => void;
  onSaveFirst: () => void;
  onInit: () => void;
  onConnect: () => void;
  onFirstPush: () => void;
}) {
  if (step === "folder") {
    return (
      <div className="git-step-body">
        <p className="collset-note">
          Nothing has been written to this folder yet. Save a collection into it — everything else
          follows from there.
        </p>
        <div className="git-actions">
          <Button size="sm" variant="primary" disabled={collections === 0} onClick={onSaveFirst}>
            Save a collection to the folder
          </Button>
        </div>
        {collections === 0 && (
          <p className="collset-note">Create a collection first; there is nothing to save yet.</p>
        )}
      </div>
    );
  }

  if (step === "repository") {
    return (
      <div className="git-step-body">
        <p className="collset-note">
          The folder exists but is not a repository. Creating one starts the history — nothing is
          sent anywhere yet.
        </p>
        <code className="git-command">git init -b main</code>
        <div className="git-actions">
          <Button size="sm" variant="primary" disabled={busy !== null} onClick={onInit}>
            {busy === "Create" ? "Creating…" : "Create the repository"}
          </Button>
        </div>
      </div>
    );
  }

  if (step === "commit") {
    return (
      <div className="git-step-body">
        <p className="collset-note">
          The repository has no commits yet. Write a message below and commit — GitHub will not
          accept a push until there is something to push.
        </p>
      </div>
    );
  }

  if (step === "remote") {
    return (
      <div className="git-step-body">
        <p className="collset-note">Now point the folder at a repository on GitHub.</p>
        <ol className="git-howto">
          <li>
            On GitHub, click <strong>New repository</strong>.
          </li>
          <li>
            Give it a name and leave it <strong>empty</strong> — no README, no .gitignore, no
            licence. Anything already in it would collide with what is here.
          </li>
          <li>Choose Private unless these collections are meant to be public.</li>
          <li>Copy the URL it shows, and paste it below.</li>
        </ol>

        <div className="git-commit">
          <input
            className="input"
            value={remoteUrl}
            placeholder="https://github.com/you/your-api.git"
            aria-label="Repository URL"
            spellCheck={false}
            onChange={(e) => setRemoteUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && remoteUrl.trim() !== "") onConnect();
            }}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={busy !== null || remoteUrl.trim() === ""}
            onClick={onConnect}
          >
            {busy === "Connect" ? "Connecting…" : "Connect"}
          </Button>
        </div>
        <p className="collset-note">
          The same thing by hand: <code className="git-command">git remote add origin &lt;url&gt;</code>
        </p>
      </div>
    );
  }

  if (step === "push") {
    return (
      <div className="git-step-body">
        <p className="collset-note">
          Connected to {overview?.remote}. The first push sends the branch and makes it track the
          remote; git will ask for your GitHub sign-in if it has not already.
        </p>
        <code className="git-command">git push -u origin main</code>
        <div className="git-actions">
          <Button size="sm" variant="primary" disabled={busy !== null} onClick={onFirstPush}>
            {busy === "Push" ? "Pushing…" : "Push to GitHub"}
          </Button>
        </div>
      </div>
    );
  }

  return null;
}
