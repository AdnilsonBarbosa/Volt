/**
 * Phase 2 UI integration tests.
 *
 * The components, stores and dialogs are real; only the IPC boundary is
 * replaced, by an in-memory stand-in for the SQLite layer. That keeps the
 * whole save / open / delete flow under test without a database.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

interface FakeRow {
  id: string;
  [key: string]: unknown;
}

/** Stands in for the Rust storage layer, with the same shapes. */
class FakeBackend {
  collections: FakeRow[] = [];
  folders: FakeRow[] = [];
  requests: FakeRow[] = [];
  history: FakeRow[] = [];
  state: Record<string, string> = {};
  private counter = 0;

  id(prefix: string) {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  handle(cmd: string, args: Record<string, unknown> = {}): unknown {
    switch (cmd) {
      case "app_info":
        return { version: "0.1.0", channel: "stable", logFile: null, databaseFile: null };

      case "bootstrap":
        return {
          workspaces: [
            { id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 },
          ],
          activeWorkspaceId: "ws-1",
          state: this.state,
          databasePath: "C:/volt.db",
          schemaVersion: 1,
          storageWarning: null,
        };

      case "load_workspace_tree":
        return {
          collections: this.collections,
          folders: this.folders,
          requests: this.requests.map((r) => ({
            id: r.id,
            collectionId: r.collectionId,
            folderId: r.folderId,
            name: r.name,
            method: r.method,
            url: r.url,
            sortOrder: r.sortOrder,
          })),
        };

      case "create_collection": {
        const row = {
          id: this.id("col"),
          workspaceId: "ws-1",
          name: args.name as string,
          description: "",
          sortOrder: this.collections.length,
          createdAt: 0,
          updatedAt: 0,
        };
        this.collections.push(row);
        return row;
      }

      case "create_folder": {
        const row = {
          id: this.id("fol"),
          collectionId: args.collectionId as string,
          parentFolderId: (args.parentFolderId as string) ?? null,
          name: args.name as string,
          sortOrder: this.folders.length,
          createdAt: 0,
          updatedAt: 0,
        };
        this.folders.push(row);
        return row;
      }

      case "create_request": {
        const input = args.input as Record<string, unknown>;
        const row = {
          id: this.id("req"),
          ...input,
          sortOrder: this.requests.length,
          createdAt: 0,
          updatedAt: 0,
        };
        this.requests.push(row);
        return row;
      }

      case "update_request": {
        const index = this.requests.findIndex((r) => r.id === args.id);
        if (index === -1) throw { kind: "not_found", message: "This request no longer exists." };
        const input = args.input as Record<string, unknown>;
        this.requests[index] = { ...this.requests[index], ...input, updatedAt: 1 };
        return this.requests[index];
      }

      case "get_request": {
        const row = this.requests.find((r) => r.id === args.id);
        if (!row) throw { kind: "not_found", message: "This request no longer exists." };
        return row;
      }

      case "rename_request": {
        const row = this.requests.find((r) => r.id === args.id);
        if (!row) throw { kind: "not_found", message: "gone" };
        row.name = args.name as string;
        return row;
      }

      case "duplicate_request": {
        const source = this.requests.find((r) => r.id === args.id)!;
        const copy = { ...source, id: this.id("req"), name: `${source.name} Copy` };
        this.requests.push(copy);
        return copy;
      }

      case "delete_request":
        this.requests = this.requests.filter((r) => r.id !== args.id);
        return null;

      case "delete_collection":
        this.requests = this.requests.filter((r) => r.collectionId !== args.id);
        this.folders = this.folders.filter((f) => f.collectionId !== args.id);
        this.collections = this.collections.filter((c) => c.id !== args.id);
        return null;

      case "reorder_requests": {
        (args.orderedIds as string[]).forEach((id, index) => {
          const row = this.requests.find((r) => r.id === id);
          if (row) row.sortOrder = index;
        });
        return null;
      }

      case "reorder_collections": {
        (args.orderedIds as string[]).forEach((id, index) => {
          const row = this.collections.find((c) => c.id === id);
          if (row) row.sortOrder = index;
        });
        return null;
      }

      case "record_history": {
        const input = args.input as Record<string, unknown>;
        const row = { id: this.id("hist"), ...input, executedAt: Date.now() };
        this.history.unshift(row);
        return row;
      }

      case "list_history":
        return this.history;

      case "set_app_state":
        this.state[args.key as string] = args.value as string;
        return null;

      case "cancel_request":
        return true;

      case "execute_request":
        return {
          requestId: "r1",
          status: 200,
          statusText: "OK",
          httpVersion: "HTTP/2.0",
          headers: [],
          body: '{"ok":true}',
          bodyBytes: 11,
          truncated: false,
          durationMs: 42,
          contentType: "application/json",
          finalUrl: "https://api.example.com/users",
          error: null,
        };

      default:
        throw new Error(`unhandled command: ${cmd}`);
    }
  }
}

let backend: FakeBackend;

beforeEach(() => {
  backend = new FakeBackend();
  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(backend.handle(cmd, args ?? {})),
  );

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useLibraryStore.setState({
    ready: false,
    workspaces: [],
    activeWorkspaceId: null,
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
  return user;
}

/** Fills the dialog's name field and confirms it. */
async function fillDialog(user: ReturnType<typeof userEvent.setup>, name: string, button: RegExp) {
  const dialog = await screen.findByRole("dialog");
  const input = within(dialog).getByLabelText(/name/i);
  await user.clear(input);
  await user.type(input, name);
  await user.click(within(dialog).getByRole("button", { name: button }));
}

async function openNewRequestTab(user: ReturnType<typeof userEvent.setup>) {
  const topBar = screen.getByRole("banner");
  await user.click(within(topBar).getByRole("button", { name: /new request/i }));
  await waitFor(() => expect(screen.getByPlaceholderText(/enter request url/i)).toBeTruthy());
}

describe("first run", () => {
  it("loads the workspace and shows the collections empty state", async () => {
    await boot();

    expect(useLibraryStore.getState().activeWorkspaceId).toBe("ws-1");
    expect(await screen.findByText(/no collections yet/i)).toBeTruthy();
  });

  it("shows the workspace name in the top bar", async () => {
    await boot();
    // The picker shows the name, not the id: it is Volt's own dropdown now,
    // because the platform's popup could not be styled to match the app.
    expect(screen.getByRole("combobox", { name: "Workspace" }).textContent).toContain(
      "Local Workspace",
    );
  });
});

describe("collections", () => {
  it("creates a collection from the empty state", async () => {
    const user = await boot();

    await user.click(screen.getByRole("button", { name: /create collection/i }));
    await fillDialog(user, "Test API", /^create$/i);

    await waitFor(() => expect(backend.collections).toHaveLength(1));
    expect(backend.collections[0].name).toBe("Test API");
    expect(await screen.findByText("Test API")).toBeTruthy();
  });

  it("asks for confirmation before deleting, and cascades", async () => {
    const user = await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    backend.requests.push({
      id: "req-1",
      collectionId: "col-1",
      folderId: null,
      name: "List",
      method: "GET",
      url: "https://a.dev",
      params: [],
      headers: [],
      body: { type: "none", raw: "", form: [] },
      settings: { timeoutMs: 30000, followRedirects: true },
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    const row = await screen.findByText("Test API");
    await user.pointer({ keys: "[MouseRight]", target: row });
    await user.click(await screen.findByRole("menuitem", { name: /delete/i }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/also delete all folders and requests/i)).toBeTruthy();
    await user.click(within(dialog).getByRole("button", { name: /delete collection/i }));

    await waitFor(() => expect(backend.collections).toHaveLength(0));
    expect(backend.requests).toHaveLength(0);

    // And it leaves the screen. Asserting only on the backend is what let a
    // delete ship that emptied the database and left the row sitting there:
    // the command was sent, the refresh that follows it never ran.
    await waitFor(() => expect(screen.queryByText("Test API")).toBeNull());
  });
});

describe("saving requests", () => {
  it("asks where to save the first time, then writes the request", async () => {
    const user = await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    await openNewRequestTab(user);
    await user.type(
      screen.getByPlaceholderText(/enter request url/i),
      "https://api.example.com/users",
    );

    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await fillDialog(user, "List Users", /^save$/i);

    await waitFor(() => expect(backend.requests).toHaveLength(1));
    const saved = backend.requests[0];
    expect(saved.name).toBe("List Users");
    expect(saved.url).toBe("https://api.example.com/users");
    expect(saved.collectionId).toBe("col-1");

    // The tab is no longer dirty and now points at the stored row.
    const tab = useAppStore.getState().tabs[0];
    expect(tab.dirty).toBe(false);
    expect(tab.saved?.requestId).toBe(saved.id);
  });

  it("updates the existing row on later saves instead of creating another", async () => {
    const user = await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    await openNewRequestTab(user);
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://a.dev/v1");
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await fillDialog(user, "List", /^save$/i);
    await waitFor(() => expect(backend.requests).toHaveLength(1));

    await user.type(screen.getByPlaceholderText(/enter request url/i), "/users");
    expect(useAppStore.getState().tabs[0].dirty).toBe(true);

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(useAppStore.getState().tabs[0].dirty).toBe(false));
    expect(backend.requests).toHaveLength(1);
    expect(backend.requests[0].url).toBe("https://a.dev/v1/users");
  });

  it("marks the tab dirty when a saved request is edited", async () => {
    const user = await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    backend.requests.push({
      id: "req-1",
      collectionId: "col-1",
      folderId: null,
      name: "List",
      method: "GET",
      url: "https://a.dev",
      params: [],
      headers: [],
      body: { type: "none", raw: "", form: [] },
      settings: { timeoutMs: 30000, followRedirects: true },
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    await useLibraryStore.getState().openRequest("req-1");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    expect(useAppStore.getState().tabs[0].dirty).toBe(false);

    await user.type(screen.getByPlaceholderText(/enter request url/i), "/x");
    expect(useAppStore.getState().tabs[0].dirty).toBe(true);
    expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
  });
});

describe("opening saved requests", () => {
  it("loads the stored contents into the editor", async () => {
    await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    backend.requests.push({
      id: "req-1",
      collectionId: "col-1",
      folderId: null,
      name: "List Users",
      method: "POST",
      url: "https://api.example.com/users",
      params: [{ id: "p1", key: "page", value: "2", enabled: true }],
      headers: [{ id: "h1", key: "X-Token", value: "abc", enabled: true }],
      body: { type: "json", raw: '{"a":1}', form: [] },
      settings: { timeoutMs: 12000, followRedirects: false },
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    await useLibraryStore.getState().openRequest("req-1");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    const request = useAppStore.getState().tabs[0].request;
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://api.example.com/users");
    expect(request.params[0]).toMatchObject({ key: "page", value: "2" });
    expect(request.headers[0]).toMatchObject({ key: "X-Token", value: "abc" });
    expect(request.body.raw).toBe('{"a":1}');
    expect(request.timeoutMs).toBe(12000);
    expect(request.followRedirects).toBe(false);
  });

  it("focuses the existing tab instead of opening a second one", async () => {
    await boot();
    backend.requests.push({
      id: "req-1",
      collectionId: "col-1",
      folderId: null,
      name: "List",
      method: "GET",
      url: "https://a.dev",
      params: [],
      headers: [],
      body: { type: "none", raw: "", form: [] },
      settings: { timeoutMs: 30000, followRedirects: true },
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });

    await useLibraryStore.getState().openRequest("req-1");
    await useLibraryStore.getState().openRequest("req-1");

    expect(useAppStore.getState().tabs).toHaveLength(1);
  });
});

describe("unsaved changes", () => {
  it("asks before closing a modified tab and can discard", async () => {
    const user = await boot();
    await openNewRequestTab(user);
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://a.dev");

    await user.click(screen.getByRole("button", { name: /close untitled request/i }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/have not been saved/i)).toBeTruthy();

    await user.click(within(dialog).getByRole("button", { name: /discard/i }));
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(0));
  });

  it("keeps the tab open when the prompt is cancelled", async () => {
    const user = await boot();
    await openNewRequestTab(user);
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://a.dev");

    await user.click(screen.getByRole("button", { name: /close untitled request/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /cancel/i }));

    expect(useAppStore.getState().tabs).toHaveLength(1);
  });

  it("closes a clean tab without asking", async () => {
    const user = await boot();
    await openNewRequestTab(user);

    await user.click(screen.getByRole("button", { name: /close untitled request/i }));

    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(0));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("history", () => {
  it("records an executed request", async () => {
    const user = await boot();
    await openNewRequestTab(user);
    await user.type(
      screen.getByPlaceholderText(/enter request url/i),
      "https://api.example.com/users",
    );
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(backend.history).toHaveLength(1));
    const entry = backend.history[0] as Record<string, unknown>;
    expect(entry.method).toBe("GET");
    expect(entry.status).toBe(200);
    expect(entry.durationMs).toBe(42);
    expect(entry.workspaceId).toBe("ws-1");
  });

  it("lists entries and opens one in the editor", async () => {
    const user = await boot();
    useLibraryStore.setState({
      history: [
        {
          id: "h1",
          workspaceId: "ws-1",
          method: "GET",
          url: "https://api.example.com/orders",
          status: 200,
          durationMs: 120,
          responseSize: 340,
          errorKind: null,
          executedAt: Date.now(),
          snapshot: {
            method: "GET",
            url: "https://api.example.com/orders",
            params: [],
            headers: [],
            body: { type: "none", raw: "", form: [] },
            settings: { timeoutMs: 30000, followRedirects: true },
            redacted: false,
          },
        },
      ],
    });

    await user.click(screen.getByRole("button", { name: /history/i }));
    const item = await screen.findByText("https://api.example.com/orders");

    await user.dblClick(item);
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    expect(useAppStore.getState().tabs[0].request.url).toBe("https://api.example.com/orders");
  });

  it("shows an empty state when nothing has been run", async () => {
    const user = await boot();
    await user.click(screen.getByRole("button", { name: /history/i }));
    expect(await screen.findByText(/no request history yet/i)).toBeTruthy();
  });
});

describe("save as", () => {
  it("creates a second request and leaves the original alone", async () => {
    const user = await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    backend.requests.push({
      id: "req-1",
      collectionId: "col-1",
      folderId: null,
      name: "List",
      method: "GET",
      url: "https://a.dev/original",
      params: [],
      headers: [],
      body: { type: "none", raw: "", form: [] },
      settings: { timeoutMs: 30000, followRedirects: true },
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();
    await useLibraryStore.getState().openRequest("req-1");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    await user.keyboard("{Control>}{Shift>}s{/Shift}{/Control}");
    await fillDialog(user, "List Copy", /^save$/i);

    await waitFor(() => expect(backend.requests).toHaveLength(2));
    expect(backend.requests[0].url).toBe("https://a.dev/original");
    expect(backend.requests[1].name).toBe("List Copy");

    // The tab now follows the copy, not the original.
    expect(useAppStore.getState().tabs[0].saved?.requestId).toBe(backend.requests[1].id);
  });
});

describe("ordering", () => {
  function seedTwoRequests() {
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    ["First", "Second"].forEach((name, index) =>
      backend.requests.push({
        id: `req-${index + 1}`,
        collectionId: "col-1",
        folderId: null,
        name,
        method: "GET",
        url: `https://a.dev/${name}`,
        params: [],
        headers: [],
        body: { type: "none", raw: "", form: [] },
        settings: { timeoutMs: 30000, followRedirects: true },
        sortOrder: index,
        createdAt: 0,
        updatedAt: 0,
      }),
    );
  }

  it("moves a request down among its siblings and persists the order", async () => {
    await boot();
    seedTwoRequests();
    await useLibraryStore.getState().refreshTree();

    await useLibraryStore.getState().reorderSibling("req-1", "request", 1);

    const order = backend.requests
      .slice()
      .sort((a, b) => (a.sortOrder as number) - (b.sortOrder as number))
      .map((r) => r.name);
    expect(order).toEqual(["Second", "First"]);
  });

  it("does nothing at the edges", async () => {
    await boot();
    seedTwoRequests();
    await useLibraryStore.getState().refreshTree();

    await useLibraryStore.getState().reorderSibling("req-1", "request", -1);

    const order = backend.requests
      .slice()
      .sort((a, b) => (a.sortOrder as number) - (b.sortOrder as number))
      .map((r) => r.name);
    expect(order).toEqual(["First", "Second"]);
  });

  it("keeps requests in separate folders independent", async () => {
    await boot();
    seedTwoRequests();
    backend.requests.push({
      id: "req-3",
      collectionId: "col-1",
      folderId: "fol-1",
      name: "Nested",
      method: "GET",
      url: "https://a.dev/nested",
      params: [],
      headers: [],
      body: { type: "none", raw: "", form: [] },
      settings: { timeoutMs: 30000, followRedirects: true },
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    await useLibraryStore.getState().reorderSibling("req-3", "request", 1);

    // The nested request is alone in its folder, so nothing moves.
    expect(backend.requests.find((r) => r.id === "req-3")!.sortOrder).toBe(0);
    expect(backend.requests.find((r) => r.id === "req-1")!.sortOrder).toBe(0);
  });
});

describe("state restore", () => {
  it("remembers which saved requests were open", async () => {
    const user = await boot();
    backend.collections.push({
      id: "col-1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    await openNewRequestTab(user);
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://a.dev");
    await user.click(screen.getByRole("button", { name: /^save$/i }));
    await fillDialog(user, "List", /^save$/i);

    await waitFor(() => expect(backend.requests).toHaveLength(1));
    await waitFor(() =>
      expect(backend.state.openRequestIds).toBe(JSON.stringify([backend.requests[0].id])),
    );
  });
});


