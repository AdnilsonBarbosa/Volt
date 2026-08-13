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
import { parseDataFile } from "./core/runner/data";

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

// ---------------------------------------------------------------------------
// Iterations, data and reports
// ---------------------------------------------------------------------------

/** The values each execution actually received, keyed by variable name. */
function sentVariables(): Record<string, string>[] {
  return invoke.mock.calls
    .filter(([cmd]) => cmd === "execute_request")
    .map(([, args]) => {
      const runtime = (args as { runtime?: { name: string; value: string }[] }).runtime ?? [];
      return Object.fromEntries(runtime.map((v) => [v.name, v.value]));
    });
}

describe("a run driven by options", () => {
  it("repeats the whole list once per iteration", async () => {
    const user = await boot();
    useRunnerStore.getState().setOptions({ iterations: 3 });
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    expect(executionOrder).toEqual([
      "root", "list", "create",
      "root", "list", "create",
      "root", "list", "create",
    ]);
    expect(useRunnerStore.getState().summary?.total).toBe(9);
  });

  it("numbers each pass so a result can be told from its repeat", async () => {
    const user = await boot();
    useRunnerStore.getState().setOptions({ iterations: 2 });
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const iterations = useRunnerStore.getState().records.map((r) => r.item.iteration);
    expect(iterations).toEqual([1, 1, 1, 2, 2, 2]);
  });

  it("stops at the first failure when asked to", async () => {
    statuses = { list: 500 };
    const user = await boot();
    useRunnerStore.getState().setOptions({ stopOnFailure: true });
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    // The third request is never sent, and is reported as skipped rather than
    // quietly missing from the results.
    expect(executionOrder).toEqual(["root", "list"]);
    expect(useRunnerStore.getState().summary?.skipped).toBe(1);
  });

  it("waits between requests when a delay is set", async () => {
    const user = await boot();
    useRunnerStore.getState().setOptions({ delayMs: 60 });

    const started = Date.now();
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    // Three requests, two gaps. A lower bound only — the upper one depends on
    // how busy the machine is, and asserting it would be a flaky test.
    expect(Date.now() - started).toBeGreaterThanOrEqual(120);
    expect(executionOrder).toEqual(["root", "list", "create"]);
  });

  it("carries on past a failure by default", async () => {
    statuses = { list: 500 };
    const user = await boot();
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
    expect(executionOrder).toEqual(["root", "list", "create"]);
  });
});

describe("a run driven by a data file", () => {
  const csv = "email,plan\nana@x.dev,pro\nbea@x.dev,free\n";

  it("runs once per row and binds the columns as variables", async () => {
    const user = await boot();
    useRunnerStore.getState().setData(parseDataFile(csv, "users.csv"));
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    expect(executionOrder).toEqual(["root", "list", "create", "root", "list", "create"]);

    const sent = sentVariables();
    expect(sent[0]).toMatchObject({ email: "ana@x.dev", plan: "pro" });
    expect(sent[3]).toMatchObject({ email: "bea@x.dev", plan: "free" });
  });

  it("lets the row count decide, ignoring the iteration field", async () => {
    const user = await boot();
    useRunnerStore.getState().setOptions({ iterations: 7 });
    useRunnerStore.getState().setData(parseDataFile(csv, "users.csv"));
    await runCollection(user);

    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));
    expect(useRunnerStore.getState().summary?.total).toBe(6);
  });
});

describe("the report", () => {
  it("is nothing until a run has finished", async () => {
    await boot();
    expect(useRunnerStore.getState().report("json")).toBeNull();
  });

  it("records every result as JSON", async () => {
    statuses = { list: 404 };
    const user = await boot();
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const file = useRunnerStore.getState().report("json")!;
    expect(file.name).toMatch(/^test-api-.*\.json$/);

    const parsed = JSON.parse(file.contents);
    expect(parsed.title).toBe("Test API");
    expect(parsed.summary.total).toBe(3);
    expect(parsed.records).toHaveLength(3);
    expect(parsed.records[1]).toMatchObject({ name: "List users", status: 404, outcome: "failed" });
  });

  it("writes a standalone HTML page", async () => {
    const user = await boot();
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const file = useRunnerStore.getState().report("html")!;
    expect(file.name).toMatch(/\.html$/);
    expect(file.contents).toContain("<!doctype html>");
    expect(file.contents).toContain("List users");
    // Nothing is fetched when the page opens: a report that reaches the
    // network renders differently elsewhere, and tells whoever hosts the
    // resource when it was read. Request URLs appear as text in the table,
    // which is the point of the report — what must not appear is anything the
    // browser would go and load.
    expect(file.contents).not.toMatch(/<script|<link|<iframe|<img/i);
    expect(file.contents).not.toMatch(/\ssrc=|\shref=|@import|url\(/i);
  });

  it("names the data file it was driven by", async () => {
    const user = await boot();
    useRunnerStore.getState().setData(parseDataFile("id\n1\n2\n", "ids.csv"));
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const parsed = JSON.parse(useRunnerStore.getState().report("json")!.contents);
    expect(parsed.dataFile).toBe("ids.csv");
    expect(parsed.iterations).toBe(2);
  });

  it("carries no headers, body or credentials", async () => {
    const user = await boot();
    await runCollection(user);
    await waitFor(() => expect(useRunnerStore.getState().phase).toBe("finished"));

    const parsed = JSON.parse(useRunnerStore.getState().report("json")!.contents);
    const record = parsed.records[0];

    expect(record).not.toHaveProperty("headers");
    expect(record).not.toHaveProperty("body");
    expect(record).not.toHaveProperty("auth");
    expect(Object.keys(record).sort()).toEqual(
      ["assertions", "durationMs", "error", "iteration", "method", "name", "outcome", "path", "status", "url"],
    );
  });
});
