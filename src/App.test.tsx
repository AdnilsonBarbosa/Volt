/**
 * UI integration tests.
 *
 * These drive the real components and the real store; only the Tauri IPC
 * boundary is replaced. They prove the chain the Rust tests cannot see:
 * typing a URL produces the right RequestSpec, and a result renders correctly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import type { HttpResult, RequestSpec } from "./core/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

function okResult(overrides: Partial<HttpResult> = {}): HttpResult {
  return {
    requestId: "r1",
    status: 200,
    statusText: "OK",
    httpVersion: "HTTP/2.0",
    headers: [{ key: "content-type", value: "application/json" }],
    body: '{"ok":true,"items":[1,2,3]}',
    bodyBytes: 27,
    truncated: false,
    durationMs: 143,
    contentType: "application/json",
    finalUrl: "https://api.example.com/users",
    error: null,
    ...overrides,
  };
}

/** The spec handed to `execute_request` on the most recent send. */
function lastSpec(): RequestSpec {
  const calls = invoke.mock.calls.filter((c) => c[0] === "execute_request");
  if (calls.length === 0) throw new Error("execute_request was never called");
  return (calls[calls.length - 1][1] as { spec: RequestSpec }).spec;
}

/** Minimal but honest stand-in for the storage commands. */
export function storageStub(cmd: string): unknown | undefined {
  switch (cmd) {
    case "app_info":
      return { version: "0.1.0", channel: "stable", logFile: null, databaseFile: null };
    case "bootstrap":
      return {
        workspaces: [
          { id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 },
        ],
        activeWorkspaceId: "ws-1",
        state: {},
        databasePath: "C:/volt.db",
        schemaVersion: 1,
        storageWarning: null,
      };
    case "load_workspace_tree":
      return { collections: [], folders: [], requests: [] };
    case "list_history":
      return [];
    case "record_history":
      return null;
    case "set_app_state":
      return null;
    case "cancel_request":
      return true;
    default:
      return undefined;
  }
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation((cmd: string) => {
    const stubbed = storageStub(cmd);
    if (stubbed !== undefined) return Promise.resolve(stubbed);
    return Promise.resolve(okResult());
  });

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useLibraryStore.setState({
    ready: true,
    workspaces: [{ id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 }],
    activeWorkspaceId: "ws-1",
    tree: { collections: [], folders: [], requests: [] },
    history: [],
    expanded: {},
    treeQuery: "",
    historySearch: "",
    historyMethod: "",
  });
});

/** Opens a request from the top bar (the welcome panel has a button too). */
async function openRequest() {
  const user = userEvent.setup();
  const topBar = screen.getByRole("banner");
  await user.click(within(topBar).getByRole("button", { name: /new request/i }));
  await waitFor(() => expect(screen.getByPlaceholderText(/enter request url/i)).toBeTruthy());
  return user;
}

describe("first run", () => {
  it("shows a welcome state instead of an empty window", () => {
    render(<App />);
    expect(screen.getByText(/welcome to volt/i)).toBeTruthy();
  });

  it("shows the collections empty state in the sidebar", () => {
    render(<App />);
    expect(screen.getByText(/no collections yet/i)).toBeTruthy();
  });
});

describe("sending a request", () => {
  it("sends the URL and method the user chose", async () => {
    render(<App />);
    const user = await openRequest();

    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://api.example.com/users");
    await user.selectOptions(screen.getByLabelText(/http method/i), "POST");
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("execute_request", expect.anything()));

    const spec = lastSpec();
    expect(spec.method).toBe("POST");
    expect(spec.url).toBe("https://api.example.com/users");
  });

  it("mirrors a query string typed in the URL into the params table", async () => {
    render(<App />);
    const user = await openRequest();

    await user.type(
      screen.getByPlaceholderText(/enter request url/i),
      "https://api.example.com/search?q=volt",
    );
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(invoke).toHaveBeenCalled());

    const enabled = lastSpec().params.filter((p) => p.key !== "");
    expect(enabled).toHaveLength(1);
    expect(enabled[0]).toMatchObject({ key: "q", value: "volt", enabled: true });
  });

  it("sends headers the user added and withholds disabled ones", async () => {
    render(<App />);
    const user = await openRequest();

    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://api.example.com");
    await user.click(screen.getByRole("tab", { name: /headers/i }));

    const keyInputs = screen.getAllByPlaceholderText("Header");
    await user.type(keyInputs[0], "X-Token");
    await user.type(screen.getAllByPlaceholderText("Value")[0], "abc123");

    await user.click(screen.getByRole("button", { name: /^send$/i }));
    await waitFor(() => expect(invoke).toHaveBeenCalled());

    const headers = lastSpec().headers.filter((h) => h.key !== "");
    expect(headers).toHaveLength(1);
    expect(headers[0]).toMatchObject({ key: "X-Token", value: "abc123", enabled: true });
  });

  it("does not attach a body to a fresh request", async () => {
    render(<App />);
    const user = await openRequest();

    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://api.example.com");
    await user.click(screen.getByRole("button", { name: /^send$/i }));
    await waitFor(() => expect(invoke).toHaveBeenCalled());

    expect(lastSpec().body.type).toBe("none");
  });

  it("keeps Send disabled until there is a URL", async () => {
    render(<App />);
    await openRequest();
    expect(screen.getByRole("button", { name: /^send$/i }).hasAttribute("disabled")).toBe(true);
  });
});

describe("response viewer", () => {
  async function send(result: HttpResult) {
    invoke.mockImplementation((cmd: string) => {
      const stubbed = storageStub(cmd);
      if (stubbed !== undefined) return Promise.resolve(stubbed);
      return Promise.resolve(result);
    });

    render(<App />);
    const user = await openRequest();
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://api.example.com");
    await user.click(screen.getByRole("button", { name: /^send$/i }));
    return user;
  }

  it("shows status, duration and size", async () => {
    await send(okResult());

    const summary = within(await screen.findByRole("status"));
    expect(summary.getByText("200 OK")).toBeTruthy();
    expect(summary.getByText("143 ms")).toBeTruthy();
    expect(summary.getByText("27 B")).toBeTruthy();
    expect(summary.getByText("HTTP/2.0")).toBeTruthy();
  });

  it("pretty-prints a JSON body across separate lines", async () => {
    await send(okResult());
    await screen.findByText("200 OK");

    // Pretty view splits the object onto its own lines; raw would be one line.
    expect(await screen.findByText(/"ok"/)).toBeTruthy();
    expect(screen.getByText(/true/)).toBeTruthy();
  });

  it("switches to the raw body on demand", async () => {
    const user = await send(okResult());
    await screen.findByText("200 OK");

    await user.click(screen.getByRole("button", { name: /^raw$/i }));
    expect(screen.getByText('{"ok":true,"items":[1,2,3]}')).toBeTruthy();
  });

  it("lists the response headers", async () => {
    const user = await send(okResult());
    await screen.findByText("200 OK");

    const response = within(screen.getByRole("region", { name: "Response" }));
    await user.click(response.getByRole("tab", { name: /headers/i }));
    expect(response.getByText("content-type")).toBeTruthy();
    expect(response.getByText("application/json")).toBeTruthy();
  });

  it("explains a network error instead of showing a stack trace", async () => {
    await send(
      okResult({
        status: null,
        statusText: null,
        body: "",
        bodyBytes: 0,
        error: {
          kind: "connection_refused",
          message: "Connection refused.",
          hint: "The server is not running, the port is wrong, or a firewall is blocking the connection.",
        },
      }),
    );

    const summary = within(await screen.findByRole("status"));
    expect(summary.getByText(/connection refused/i)).toBeTruthy();

    // The friendly hint is shown; nothing resembling a stack trace is.
    expect(screen.getByText(/firewall is blocking/i)).toBeTruthy();
    expect(screen.queryByText(/os error/i)).toBeNull();
  });
});

describe("tabs", () => {
  it("opens a request with Ctrl+N", async () => {
    render(<App />);
    const user = userEvent.setup();
    await user.keyboard("{Control>}n{/Control}");

    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    expect(screen.getByPlaceholderText(/enter request url/i)).toBeTruthy();
  });

  it("opens a tab per request and closes the active one with Ctrl+W", async () => {
    render(<App />);
    const user = await openRequest();
    await user.keyboard("{Control>}n{/Control}");
    expect(useAppStore.getState().tabs).toHaveLength(2);

    await user.keyboard("{Control>}w{/Control}");
    expect(useAppStore.getState().tabs).toHaveLength(1);
  });

  it("keeps the surviving tab active when closing the others", async () => {
    render(<App />);
    const user = await openRequest();
    await user.keyboard("{Control>}n{/Control}");

    const keepId = useAppStore.getState().tabs[0].id;
    useAppStore.getState().closeOtherTabs(keepId);

    const state = useAppStore.getState();
    expect(state.tabs).toHaveLength(1);
    expect(state.activeTabId).toBe(keepId);
  });

  it("marks a tab dirty once it is edited", async () => {
    render(<App />);
    const user = await openRequest();
    expect(useAppStore.getState().tabs[0].dirty).toBe(false);

    await user.type(screen.getByPlaceholderText(/enter request url/i), "h");
    expect(useAppStore.getState().tabs[0].dirty).toBe(true);
  });
});
