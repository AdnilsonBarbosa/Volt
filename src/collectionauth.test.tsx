/**
 * Authorization defined once on a collection, and inherited by its requests.
 *
 * The behaviour worth holding up is what a person sees and what crosses the
 * IPC boundary: a request that inherits must say where its credential comes
 * from, and the send must carry the collection id — because that is what lets
 * Rust find the token without it ever passing through the webview.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import { emptyAuth, type AuthConfig } from "./core/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

let calls: Call[] = [];
/** What the tree carries: the shape of the auth, credential blanked. */
let collectionAuth: AuthConfig = emptyAuth();
/** What the vault hands back when the editor asks. */
let storedAuth: AuthConfig = emptyAuth();

const COLLECTION = {
  id: "col-1",
  workspaceId: "ws-1",
  name: "Test API",
  description: "",
  sortOrder: 0,
  createdAt: 0,
  updatedAt: 0,
};

const REQUEST = {
  id: "req-1",
  collectionId: "col-1",
  folderId: null,
  name: "List users",
  method: "GET",
  url: "https://api.example.com/users",
  params: [],
  headers: [],
  body: { type: "none", raw: "", form: [] },
  settings: { timeoutMs: 30000, followRedirects: true },
  auth: { ...emptyAuth(), type: "inherit" as const },
  tests: { assertions: [], captures: [], captureTarget: "" },
  sortOrder: 0,
  createdAt: 0,
  updatedAt: 0,
};

function handle(cmd: string, args: Record<string, unknown>): unknown {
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
        databasePath: "C:/fogo.db",
        schemaVersion: 5,
        storageWarning: null,
        environments: [],
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };

    case "load_workspace_tree":
      return {
        collections: [{ ...COLLECTION, auth: collectionAuth }],
        folders: [],
        requests: [
          {
            id: REQUEST.id,
            collectionId: REQUEST.collectionId,
            folderId: null,
            name: REQUEST.name,
            method: REQUEST.method,
            url: REQUEST.url,
            sortOrder: 0,
          },
        ],
      };

    case "get_request":
      return REQUEST;

    case "get_collection_auth":
      return storedAuth;

    case "set_collection_auth": {
      const auth = args.auth as AuthConfig;
      storedAuth = auth;
      // What the backend stores: a literal credential goes to the vault, so
      // the copy the tree gets back has it blanked.
      collectionAuth = { ...auth, token: auth.token.startsWith("{{") ? auth.token : "" };
      return { ...COLLECTION, auth: collectionAuth };
    }

    case "execute_request":
      return {
        requestId: "req-1",
        status: 200,
        statusText: "OK",
        httpVersion: "HTTP/2.0",
        headers: [],
        body: "{}",
        bodyBytes: 2,
        truncated: false,
        durationMs: 5,
        contentType: "application/json",
        finalUrl: REQUEST.url,
        error: null,
      };

    default:
      return null;
  }
}

beforeEach(() => {
  calls = [];
  collectionAuth = emptyAuth();
  storedAuth = emptyAuth();

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args: args ?? {} });
    return Promise.resolve(handle(cmd, args ?? {}));
  });

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useLibraryStore.setState({
    ready: false,
    workspaces: [],
    activeWorkspaceId: null,
    environments: [],
    activeEnvironmentId: null,
    editingEnvironmentId: null,
    editingCollectionId: null,
    secretStore: "",
    secretStoreDegraded: false,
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
  await screen.findByText("Test API");
  return user;
}

type User = ReturnType<typeof userEvent.setup>;

async function openSettings(user: User) {
  await user.click(screen.getByRole("button", { name: /settings for Test API/i }));
  await screen.findByRole("heading", { name: "Test API" });
}

/** Opens the collection's only saved request in a tab. */
async function openSavedRequest(user: User) {
  // The collection starts collapsed, so its requests are not on screen yet.
  await user.click(screen.getByText("Test API"));
  await user.dblClick(await screen.findByText("List users"));
  await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
}

async function openRequestAuth(user: User) {
  await openSavedRequest(user);
  await user.click(await screen.findByRole("tab", { name: /authorization/i }));
}

describe("collection authorization", () => {
  it("is reachable from the collection row", async () => {
    const user = await boot();
    await openSettings(user);

    expect(screen.getByText(/Inherit from collection/i)).toBeTruthy();
    expect(useLibraryStore.getState().editingCollectionId).toBe("col-1");
  });

  it("saves a token typed on the collection", async () => {
    const user = await boot();
    await openSettings(user);

    await user.selectOptions(screen.getByLabelText(/^type$/i), "bearer");
    await user.type(screen.getByPlaceholderText(/token or/i), "shared-token");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() =>
      expect(calls.some((c) => c.cmd === "set_collection_auth")).toBe(true),
    );
    const sent = calls.find((c) => c.cmd === "set_collection_auth")!.args.auth as AuthConfig;
    expect(sent).toMatchObject({ type: "bearer", token: "shared-token" });
  });

  it("does not offer a collection the choice of inheriting from itself", async () => {
    const user = await boot();
    await openSettings(user);

    const options = [...screen.getByLabelText(/^type$/i).querySelectorAll("option")].map(
      (o) => o.value,
    );
    expect(options).not.toContain("inherit");
  });

  it("refuses to show an empty form when the credential could not be read", async () => {
    // Saving that form would replace a token nobody was able to read.
    invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => {
      calls.push({ cmd, args: args ?? {} });
      if (cmd === "get_collection_auth") {
        return Promise.reject({ kind: "storage_failed", message: "vault unavailable" });
      }
      return Promise.resolve(handle(cmd, args ?? {}));
    });

    const user = await boot();
    await openSettings(user);

    expect(await screen.findByText(/could not be read/i)).toBeTruthy();
    expect(screen.queryByLabelText(/^type$/i)).toBeNull();
  });

  it("asks the vault for the credential only when the editor opens", async () => {
    const user = await boot();
    expect(calls.some((c) => c.cmd === "get_collection_auth")).toBe(false);

    await openSettings(user);
    expect(calls.some((c) => c.cmd === "get_collection_auth")).toBe(true);
  });
});

describe("a request that inherits", () => {
  it("names the collection its credential comes from", async () => {
    collectionAuth = { ...emptyAuth(), type: "bearer" };
    const user = await boot();
    await openRequestAuth(user);

    // Reading "Inherit" with nothing else on screen is what makes an empty
    // Authorization header look like a bug.
    expect(screen.getByText(/Uses the/i).textContent).toContain("Bearer Token");
    expect(screen.getByText(/Uses the/i).textContent).toContain("Test API");
  });

  it("offers to set the token when the collection defines none", async () => {
    const user = await boot();
    await openRequestAuth(user);

    expect(screen.getByText(/does not define any authorization/i)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /set it on Test API/i }));
    expect(useLibraryStore.getState().editingCollectionId).toBe("col-1");
  });

  it("sends the collection id so the token can be found in Rust", async () => {
    const user = await boot();
    await openSavedRequest(user);

    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(calls.some((c) => c.cmd === "execute_request")).toBe(true));
    const sent = calls.find((c) => c.cmd === "execute_request")!.args;
    expect(sent.collectionId).toBe("col-1");
    // The credential itself is never part of the payload.
    expect(JSON.stringify(sent)).not.toContain("shared-token");
  });

  it("sends no collection id for a tab that was never saved", async () => {
    const user = await boot();
    const topBar = screen.getByRole("banner");
    await user.click(within(topBar).getByRole("button", { name: /new request/i }));
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://api.example.com");
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(calls.some((c) => c.cmd === "execute_request")).toBe(true));
    expect(calls.find((c) => c.cmd === "execute_request")!.args.collectionId).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Finding the git panel
// ---------------------------------------------------------------------------

describe("reaching folder and git settings", () => {
  it("has an entry of its own in the collection menu", async () => {
    const user = await boot();
    await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Test API") });

    // It used to live under "Authorization…", below the auth form, where
    // nobody looking for git would have found it.
    expect(await screen.findByRole("menuitem", { name: /folder & git/i })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /^authorization…$/i })).toBeNull();
    expect(screen.getByRole("menuitem", { name: /collection settings/i })).toBeTruthy();
  });

  it("opens straight onto git, not onto authorization", async () => {
    const user = await boot();
    await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Test API") });
    await user.click(await screen.findByRole("menuitem", { name: /folder & git/i }));

    const tab = await screen.findByRole("tab", { name: /folder & git/i });
    expect(tab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: /^authorization$/i }).getAttribute("aria-selected")).toBe(
      "false",
    );
  });

  it("opens onto authorization from the settings entry", async () => {
    const user = await boot();
    await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Test API") });
    await user.click(await screen.findByRole("menuitem", { name: /collection settings/i }));

    const tab = await screen.findByRole("tab", { name: /^authorization$/i });
    expect(tab.getAttribute("aria-selected")).toBe("true");
  });

  it("lets the user move between the two once open", async () => {
    const user = await boot();
    await openSettings(user);

    await user.click(await screen.findByRole("tab", { name: /folder & git/i }));

    expect(
      screen.getByRole("tab", { name: /folder & git/i }).getAttribute("aria-selected"),
    ).toBe("true");

    // And that pane is showing, including the way through to git — which
    // works on the whole collections folder rather than this collection.
    expect(await screen.findByText(/one repository holds all of them/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /open git/i })).toBeTruthy();
  });

  it("sends the user to the one git screen rather than a per-collection one", async () => {
    const user = await boot();
    await openSettings(user);
    await user.click(await screen.findByRole("tab", { name: /folder & git/i }));

    await user.click(screen.getByRole("button", { name: /open git/i }));

    expect(useLibraryStore.getState().gitOpen).toBe(true);
    expect(useLibraryStore.getState().editingCollectionId).toBeNull();
  });
});
