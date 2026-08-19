/**
 * The git screen.
 *
 * The engine is proved on the Rust side against a real repository. What is
 * checked here is what a person meets: that git works on **one** folder rather
 * than one per collection, that the GitHub steps appear in the order they
 * happen, and that no failure is ever a dead end.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GitScreen } from "./components/collections/GitScreen";
import { useLibraryStore } from "./store/libraryStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "./store/settingsStore";
import {
  asGitError,
  connectStep,
  describeDrift,
  tidyRemoteUrl,
  type GitOverview,
  type GitStatus,
} from "./core/git";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let answers: Record<string, unknown> = {};
let calls: { cmd: string; args: Record<string, unknown> }[] = [];

const ROOT = "C:/Users/barbo/Documents/Fogo Collections";

const clean: GitStatus = {
  branch: "main",
  upstream: "origin/main",
  ahead: 0,
  behind: 0,
  files: [],
  clean: true,
  unborn: false,
};

const dirty: GitStatus = {
  ...clean,
  ahead: 2,
  behind: 1,
  clean: false,
  files: [
    { path: "test-api/01-ping.json", state: "modified", staged: false },
    { path: "billing/03-new.json", state: "untracked", staged: false },
  ],
};

const connected: GitOverview = {
  root: ROOT,
  exists: true,
  repository: true,
  remote: "https://github.com/fogo/api.git",
  status: clean,
};

function fail(kind: string, message: string, hint: string | null = null) {
  return Object.assign(new Error(message), { kind, message, hint });
}

beforeEach(() => {
  answers = { git_version: "git version 2.54.0", git_overview: connected };
  calls = [];

  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args: args ?? {} });
    const answer = answers[cmd];
    if (answer instanceof Error) throw answer;
    return answer ?? null;
  });

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, plan: "free", loaded: true });
  useLibraryStore.setState({
    gitOpen: true,
    tree: {
      collections: [
        {
          id: "c1",
          workspaceId: "ws-1",
          name: "Test API",
          description: "",
          sortOrder: 0,
          createdAt: 0,
          updatedAt: 0,
        },
      ],
      folders: [],
      requests: [],
    },
  });
});

const show = () => render(<GitScreen />);

describe("one repository, not one per collection", () => {
  it("works on the collections folder", async () => {
    show();

    await waitFor(() => expect(calls.some((c) => c.cmd === "git_overview")).toBe(true));
    // The root, never a collection id.
    expect(calls.find((c) => c.cmd === "git_overview")!.args).toEqual({ root: "" });
    expect(await screen.findByTitle(ROOT)).toBeTruthy();
  });

  it("passes the configured collections folder along", async () => {
    useSettingsStore.setState({ collectionsRoot: "D:/repos/api" });
    show();

    await waitFor(() =>
      expect(calls.find((c) => c.cmd === "git_overview")!.args).toEqual({ root: "D:/repos/api" }),
    );
  });

  it("says so plainly", async () => {
    show();
    expect(await screen.findByText(/not one per collection/i)).toBeTruthy();
  });

  it("lists changes from every collection together", async () => {
    answers.git_overview = { ...connected, status: dirty };
    show();

    expect(await screen.findByText("test-api/01-ping.json")).toBeTruthy();
    expect(screen.getByText("billing/03-new.json")).toBeTruthy();
  });
});

describe("the steps to GitHub", () => {
  it("asks for a collection to be saved when the folder is empty", async () => {
    answers.git_overview = { root: ROOT, exists: false, repository: false, remote: null, status: null };
    show();

    expect(await screen.findByText(/nothing has been written to this folder/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /save a collection to the folder/i })).toBeTruthy();
  });

  it("offers to create the repository, and shows the command", async () => {
    answers.git_overview = { root: ROOT, exists: true, repository: false, remote: null, status: null };
    answers.git_init = null;
    const user = userEvent.setup();
    show();

    expect(await screen.findByText("git init -b main")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /create the repository/i }));

    await waitFor(() => expect(calls.some((c) => c.cmd === "git_init")).toBe(true));
    expect(calls.find((c) => c.cmd === "git_init")!.args).toEqual({ root: "" });
  });

  it("asks for a first commit before offering a remote", async () => {
    answers.git_overview = {
      ...connected,
      remote: null,
      status: { ...clean, upstream: null, unborn: true, branch: "main" },
    };
    show();

    expect(await screen.findByText(/no commits yet/i)).toBeTruthy();
    expect(screen.queryByLabelText("Repository URL")).toBeNull();
  });

  it("walks through creating the repository on GitHub", async () => {
    answers.git_overview = { ...connected, remote: null, status: { ...clean, upstream: null } };
    show();

    expect(await screen.findByText(/new repository/i)).toBeTruthy();
    // The one instruction that saves a failed first push.
    expect(screen.getByText(/no README, no .gitignore, no/i)).toBeTruthy();
    expect(screen.getByLabelText("Repository URL")).toBeTruthy();
  });

  it("connects the folder to a pasted URL", async () => {
    answers.git_overview = { ...connected, remote: null, status: { ...clean, upstream: null } };
    answers.git_set_remote = null;
    const user = userEvent.setup();
    show();

    await user.type(
      await screen.findByLabelText("Repository URL"),
      "https://github.com/fogo/api",
    );
    await user.click(screen.getByRole("button", { name: /^connect$/i }));

    await waitFor(() => expect(calls.some((c) => c.cmd === "git_set_remote")).toBe(true));
    // Tidied on the way through: people paste the page, not the clone URL.
    expect(calls.find((c) => c.cmd === "git_set_remote")!.args).toEqual({
      root: "",
      url: "https://github.com/fogo/api.git",
    });
  });

  it("offers the first push once a remote is set", async () => {
    answers.git_overview = { ...connected, status: { ...clean, upstream: null } };
    answers.git_push_upstream = "branch main set up to track origin/main";
    const user = userEvent.setup();
    show();

    expect(await screen.findByText("git push -u origin main")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /push to github/i }));

    await waitFor(() => expect(calls.some((c) => c.cmd === "git_push_upstream")).toBe(true));
  });

  it("says what to do when the repository does not exist yet", async () => {
    answers.git_overview = { ...connected, status: { ...clean, upstream: null } };
    answers.git_push_upstream = fail(
      "no_such_repository",
      "The remote repository was not found.",
      "Create it on GitHub first — empty, with no README — then try again.",
    );
    const user = userEvent.setup();
    show();

    await user.click(await screen.findByRole("button", { name: /push to github/i }));

    expect(await screen.findByText(/was not found/i)).toBeTruthy();
    expect(screen.getByText(/create it on GitHub first/i)).toBeTruthy();
  });

  it("stops showing the steps once everything is connected", async () => {
    show();
    await waitFor(() => expect(screen.getByText("main")).toBeTruthy());
    expect(screen.queryByText("Connect to GitHub")).toBeNull();
  });
});

describe("day to day", () => {
  it("shows the branch, the remote and the drift", async () => {
    answers.git_overview = { ...connected, status: dirty };
    show();

    expect(await screen.findByText("main")).toBeTruthy();
    expect(screen.getByText(/origin\/main/)).toBeTruthy();
    expect(screen.getByText("2 to push, 1 to pull")).toBeTruthy();
  });

  it("commits what the user typed", async () => {
    answers.git_overview = { ...connected, status: dirty };
    answers.git_commit = { commit: "a1b2c3d", files: 2 };
    const user = userEvent.setup();
    show();

    const box = await screen.findByLabelText<HTMLInputElement>("Commit message");
    await user.type(box, "Add the ping request");
    await user.click(screen.getByRole("button", { name: /^commit$/i }));

    await waitFor(() =>
      expect(calls.find((c) => c.cmd === "git_commit")!.args).toEqual({
        root: "",
        message: "Add the ping request",
      }),
    );
    await waitFor(() => expect(box.value).toBe(""));
  });

  it("keeps a failure on screen instead of letting the refresh wipe it", async () => {
    answers.git_overview = { ...connected, status: dirty };
    answers.git_push = fail("auth", "Git could not authenticate with the remote.", "Sign in once.");
    const user = userEvent.setup();
    show();

    await user.click(await screen.findByRole("button", { name: /^push$/i }));

    expect(await screen.findByText(/could not authenticate/i)).toBeTruthy();
    expect(screen.getByText("Sign in once.")).toBeTruthy();
  });

  it("says plainly when git is not installed", async () => {
    answers.git_version = null;
    show();
    expect(await screen.findByText(/git is not installed/i)).toBeTruthy();
  });
});

describe("the pieces underneath", () => {
  it("works out which step the folder is on", () => {
    expect(connectStep(null)).toBe("folder");
    expect(connectStep({ ...connected, exists: false })).toBe("folder");
    expect(connectStep({ ...connected, repository: false })).toBe("repository");
    expect(connectStep({ ...connected, status: { ...clean, unborn: true } })).toBe("commit");
    expect(connectStep({ ...connected, remote: null })).toBe("remote");
    expect(connectStep({ ...connected, status: { ...clean, upstream: null } })).toBe("push");
    expect(connectStep(connected)).toBe("connected");
  });

  it("tidies a repository URL people actually paste", () => {
    expect(tidyRemoteUrl("https://github.com/fogo/api")).toBe("https://github.com/fogo/api.git");
    expect(tidyRemoteUrl("https://github.com/fogo/api/")).toBe("https://github.com/fogo/api.git");
    expect(tidyRemoteUrl("https://github.com/fogo/api.git")).toBe("https://github.com/fogo/api.git");
    expect(tidyRemoteUrl("git@github.com:fogo/api.git")).toBe("git@github.com:fogo/api.git");
    expect(tidyRemoteUrl("  ")).toBe("");
  });

  it("leaves an address it does not recognise alone", () => {
    // Better to send it as typed than to mangle a self-hosted URL.
    expect(tidyRemoteUrl("https://git.internal/team/group/api")).toBe(
      "https://git.internal/team/group/api",
    );
  });

  it("says nothing about drift when there is none", () => {
    expect(describeDrift(clean)).toBeNull();
    expect(describeDrift({ ...clean, upstream: null, ahead: 3 })).toBeNull();
  });

  it("reads a rejected command's error, whatever shape it arrives in", () => {
    expect(asGitError({ kind: "auth", message: "no", hint: null }).kind).toBe("auth");
    expect(asGitError(new Error("bridge broke")).kind).toBe("unknown");
  });
});
