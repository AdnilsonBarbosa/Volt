/**
 * The collection runner, driven through the UI.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import { useRunnerStore } from "./store/runnerStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "./store/settingsStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

interface Row {
  id: string;
  [key: string]: unknown;
}

let collections: Row[] = [];
let folders: Row[] = [];
let requests: Row[] = [];
let historyWrites = 0;
/** Status returned per request id; anything absent answers 200. */
let statuses: Record<string, number> = {};
/** Ids that should fail to send. */
let networkFailures = new Set<string>();
let executionOrder: string[] = [];
/**
 * When set, each execution waits on this before answering, so the running
 * state can be observed rather than raced past.
 */
let hold: Promise<void> | null = null;
let release: () => void = () => {};

function holdExecutions() {
  hold = new Promise<void>((resolve) => {
    release = () => {
      hold = null;
      resolve();
    };
  });
}

function savedRequest(id: string, name: string, collectionId: string, folderId: string | null, sortOrder: number): Row {
  return {
    id,
    collectionId,
    folderId,
    name,
    method: "GET",
    url: `https://a.dev/${id}`,
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    settings: { timeoutMs: 30000, followRedirects: true },
    auth: { type: "none", username: "", password: "", token: "", apiKeyName: "", apiKeyValue: "", apiKeyLocation: "header" },
    sortOrder,
    createdAt: 0,
    updatedAt: 0,
  };
}

async function handle(cmd: string, args: Record<string, unknown>): Promise<unknown> {
  switch (cmd) {
    case "app_info":
      return {
        version: "0.1.0",
        channel: "stable",
        build: "1",
        logFile: null,
        databaseFile: null,
        secretStore: "Windows Credential Manager",
        schemaVersion: 2,
        license: { plan: "free", source: "none", available: [], planned: [] },
      };
    case "bootstrap":
      return {
        workspaces: [{ id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 }],
        activeWorkspaceId: "ws-1",
        state: {},
        databasePath: null,
        schemaVersion: 2,
        storageWarning: null,
        environments: [],
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "load_workspace_tree":
      return {
        collections,
        folders,
        requests: requests.map((r) => ({
          id: r.id,
          collectionId: r.collectionId,
          folderId: r.folderId,
          name: r.name,
          method: r.method,
          url: r.url,
          sortOrder: r.sortOrder,
        })),
      };
    case "get_request":
      return requests.find((r) => r.id === args.id);
    case "execute_request": {
      const spec = args.spec as { id: string; url: string };
      const id = spec.url.split("/").pop() ?? "";
      executionOrder.push(id);

      if (hold) await hold;

      if (networkFailures.has(id)) {
        return {
          requestId: spec.id,
          status: null,
          statusText: null,
          httpVersion: null,
          headers: [],
          body: "",
          bodyBytes: 0,
          truncated: false,
          durationMs: 5,
          contentType: null,
          finalUrl: spec.url,
          error: { kind: "connection_refused", message: "Connection refused.", hint: null },
        };
      }

      const status = statuses[id] ?? 200;
      return {
        requestId: spec.id,
        status,
        statusText: "OK",
        httpVersion: "HTTP/1.1",
        headers: [],
        body: "{}",
        bodyBytes: 2,
        truncated: false,
        durationMs: 12,
        contentType: "application/json",
        finalUrl: spec.url,
        error: null,
      };
    }
    case "record_history":
      historyWrites += 1;
      return null;
    case "list_history":
      return [];
    default:
      return null;
  }
}

beforeEach(() => {
  collections = [
    { id: "c1", workspaceId: "ws-1", name: "Test API", description: "", sortOrder: 0, createdAt: 0, updatedAt: 0 },
  ];
  folders = [
    { id: "f1", collectionId: "c1", parentFolderId: null, name: "Users", sortOrder: 0, createdAt: 0, updatedAt: 0 },
  ];
  requests = [
    savedRequest("root", "Ping", "c1", null, 0),
    savedRequest("list", "List users", "c1", "f1", 0),
    savedRequest("create", "Create user", "c1", "f1", 1),
  ];
  statuses = {};
  networkFailures = new Set();
  executionOrder = [];
  historyWrites = 0;
  hold = null;
  release = () => {};

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => handle(cmd, args ?? {}));

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, plan: "free", loaded: true });
  useRunnerStore.getState().reset();
  useLibraryStore.setState({
    ready: false,
    workspaces: [],
    activeWorkspaceId: null,
    environments: [],
    activeEnvironmentId: null,
    editingEnvironmentId: null,
    secretStore: "",
    secretStoreDegraded: false,
    databasePath: null,
    tree: { collections: [], folders: [], requests: [] },
    history: [],
    expanded: {},
    selectedNodeId: null,
    treeQuery: "",
    historySearch: "",
    historyMethod: "",
    historyExhausted: false,
    historyLoading: false,
    storageWarning: null,
  });
  useDialogStore.setState({ current: null });
});

async function boot() {
  render(<App />);
  const user = userEvent.setup();
  await waitFor(() => expect(useLibraryStore.getState().ready).toBe(true));
  await waitFor(() => expect(screen.getByText("Test API")).toBeTruthy());
  return user;
}

async function runCollection(user: ReturnType<typeof userEvent.setup>) {
  await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Test API") });
  await user.click(await screen.findByRole("menuitem", { name: /run collection/i }));
}

describe("running a collection", () => {
  it("runs every request in tree order", async () => {
    const user = await boot();
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
    expect(executionOrder).toEqual(["root", "list", "create"]);
  });

  it("shows a summary of passes and failures", async () => {
    statuses = { list: 404 };
    const user = await boot();
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const panel = screen.getByRole("region", { name: /run results/i });
    const summary = useRunnerStore.getState().summary!;
    expect(summary.passed).toBe(2);
    expect(summary.failed).toBe(1);
    expect(within(panel).getByText("Passed")).toBeTruthy();
    expect(within(panel).getByText("Failed")).toBeTruthy();
  });

  it("lists each request with its status and path", async () => {
    const user = await boot();
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const panel = screen.getByRole("region", { name: /run results/i });
    expect(within(panel).getByText("List users")).toBeTruthy();
    expect(within(panel).getByText("Ping")).toBeTruthy();
    // Two requests live in that folder, so both rows carry the path.
    expect(within(panel).getAllByText("Test API / Users")).toHaveLength(2);
    expect(within(panel).getAllByText("200")).toHaveLength(3);
  });

  it("counts a request that never reached the server as failed", async () => {
    networkFailures = new Set(["create"]);
    const user = await boot();
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    expect(useRunnerStore.getState().summary?.failed).toBe(1);
    const panel = screen.getByRole("region", { name: /run results/i });
    expect(within(panel).getByText(/connection refused/i)).toBeTruthy();
  });

  it("records each execution in history", async () => {
    const user = await boot();
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
    expect(historyWrites).toBe(3);
  });

  it("respects the privacy setting", async () => {
    const user = await boot();
    // After boot: startup hydrates settings from storage and would otherwise
    // overwrite this.
    useSettingsStore.setState({ recordHistory: false });
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
    expect(historyWrites).toBe(0);
  });
});

describe("running a folder", () => {
  it("covers only that folder", async () => {
    const user = await boot();

    // Open the collection so the folder is visible.
    await user.click(screen.getByText("Test API"));
    const folder = await screen.findByText("Users");

    await user.pointer({ keys: "[MouseRight]", target: folder });
    await user.click(await screen.findByRole("menuitem", { name: /run folder/i }));

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
    expect(executionOrder).toEqual(["list", "create"]);
  });
});

describe("progress and cancelling", () => {
  it("reports progress while running", async () => {
    const user = await boot();
    // Hold the executions so the running state can actually be observed.
    holdExecutions();
    void runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("running"));
    const panel = await screen.findByRole("region", { name: /run results/i });
    expect(within(panel).getByRole("progressbar")).toBeTruthy();
    expect(within(panel).getByRole("button", { name: /stop/i })).toBeTruthy();

    release();
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
  });

  it("stops after the request in flight when asked", async () => {
    const user = await boot();
    holdExecutions();
    void runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("running"));
    useRunnerStore.getState().cancel();
    release();

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("cancelled"));

    // The first finished; the rest are reported rather than quietly dropped.
    const summary = useRunnerStore.getState().summary!;
    expect(summary.skipped).toBeGreaterThan(0);
    expect(summary.passed + summary.failed).toBeLessThan(summary.total);
    expect(executionOrder.length).toBeLessThan(3);
  });

  it("marks the requests it did not reach as skipped", async () => {
    const user = await boot();
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    // Nothing is skipped on a complete run.
    expect(useRunnerStore.getState().summary?.skipped).toBe(0);
  });

  it("closes the panel and returns to the editor", async () => {
    const user = await boot();
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const panel = screen.getByRole("region", { name: /run results/i });
    await user.click(within(panel).getByRole("button", { name: /close/i }));

    expect(screen.queryByRole("region", { name: /run results/i })).toBeNull();
  });
});

describe("empty targets", () => {
  it("says there is nothing to run rather than opening an empty panel", async () => {
    requests = [];
    const user = await boot();
    await runCollection(user);

    expect(useRunnerStore.getState().open).toBe(false);
    expect(await screen.findByText(/nothing to run/i)).toBeTruthy();
  });
});
