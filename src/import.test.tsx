/**
 * Phase 4 UI tests: Smart Import end to end.
 *
 * The dialog, detection, preview and persistence path are all real; only the
 * IPC boundary is replaced by an in-memory stand-in for the storage layer.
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

interface Row {
  id: string;
  [key: string]: unknown;
}

/** In-memory stand-in for the storage commands. */
class Backend {
  collections: Row[] = [];
  folders: Row[] = [];
  requests: Row[] = [];
  environments: Row[] = [];
  /** The collection layers, by collection id. Never in `environments`. */
  collectionLayers: Record<string, Row> = {};
  private counter = 0;

  id(prefix: string) {
    this.counter += 1;
    return `${prefix}-${this.counter}`;
  }

  handle(cmd: string, args: Record<string, unknown>): unknown {
    switch (cmd) {
      case "app_info":
        return {
          version: "0.1.0",
          channel: "stable",
          logFile: null,
          databaseFile: null,
          secretStore: "Windows Credential Manager",
        };
      case "bootstrap":
        return {
          workspaces: [
            { id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 },
          ],
          activeWorkspaceId: "ws-1",
          state: {},
          databasePath: "C:/fogo.db",
          schemaVersion: 2,
          storageWarning: null,
          environments: this.environments,
          activeEnvironmentId: null,
          secretStore: "Windows Credential Manager",
          secretStoreDegraded: false,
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
      case "list_environments":
        return this.environments;

      case "create_collection": {
        const created = {
          id: this.id("col"),
          workspaceId: "ws-1",
          name: args.name as string,
          description: (args.description as string) ?? "",
          sortOrder: this.collections.length,
          createdAt: 0,
          updatedAt: 0,
        };
        this.collections.push(created);
        return created;
      }
      case "create_folder": {
        const created = {
          id: this.id("fol"),
          collectionId: args.collectionId as string,
          parentFolderId: (args.parentFolderId as string) ?? null,
          name: args.name as string,
          sortOrder: this.folders.length,
          createdAt: 0,
          updatedAt: 0,
        };
        this.folders.push(created);
        return created;
      }
      case "create_request": {
        const input = args.input as Record<string, unknown>;
        const created = { id: this.id("req"), ...input, sortOrder: this.requests.length };
        this.requests.push(created);
        return created;
      }
      case "create_environment": {
        const created = {
          id: this.id("env"),
          workspaceId: "ws-1",
          name: args.name as string,
          sortOrder: this.environments.length,
          createdAt: 0,
          updatedAt: 0,
          variables: [],
        };
        this.environments.push(created);
        return created;
      }
      case "get_collection_variables": {
        const collectionId = args.collectionId as string;
        this.collectionLayers[collectionId] ??= {
          id: `layer-${collectionId}`,
          workspaceId: "ws-1",
          name: "Collection variables",
          sortOrder: 0,
          createdAt: 0,
          updatedAt: 0,
          variables: [],
        };
        return this.collectionLayers[collectionId];
      }
      case "set_environment_variables": {
        // One command saves an environment or a layer, whichever holds the id.
        const row =
          this.environments.find((e) => e.id === args.id) ??
          Object.values(this.collectionLayers).find((l) => l.id === args.id)!;
        row.variables = args.variables;
        return row;
      }

      case "list_history":
      case "record_history":
      case "set_app_state":
        return cmd === "list_history" ? [] : null;
      default:
        return null;
    }
  }
}

let backend: Backend;

beforeEach(() => {
  backend = new Backend();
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
    environments: [],
    activeEnvironmentId: null,
    editingEnvironmentId: null,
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
  return user;
}

/** Opens Smart Import and pastes content into it. */
async function pasteImport(user: ReturnType<typeof userEvent.setup>, content: string) {
  await user.click(screen.getByRole("button", { name: /import/i }));
  const dialog = await screen.findByRole("dialog", { name: /smart import/i });
  const textarea = within(dialog).getByRole("textbox");
  await user.click(textarea);
  await user.paste(content);
  return dialog;
}

const CURL = `curl -X POST 'https://api.example.com/users' \\
  -H 'Authorization: Bearer {{token}}' \\
  -H 'Content-Type: application/json' \\
  -d '{"name":"Test"}'`;

const POSTMAN = JSON.stringify({
  info: {
    name: "Shop API",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  item: [
    {
      name: "Products",
      item: [
        {
          name: "List products",
          request: { method: "GET", url: "{{baseUrl}}/products" },
        },
      ],
    },
    { name: "Ping", request: { method: "GET", url: "{{baseUrl}}/ping" } },
  ],
  variable: [{ key: "baseUrl", value: "https://shop.example.com" }],
});

const OPENAPI_YAML = `
openapi: 3.0.0
info:
  title: Items API
servers:
  - url: https://items.example.com
paths:
  /items:
    get:
      summary: List items
      tags: [Items]
`;

describe("detection", () => {
  it("names the format of a pasted cURL command", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, CURL);
    expect(await within(dialog).findByText(/cURL command/i)).toBeTruthy();
  });

  it("names the format of a Postman collection", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, POSTMAN);
    expect(await within(dialog).findByText(/Postman collection/i)).toBeTruthy();
  });

  it("names the format of an OpenAPI YAML document", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, OPENAPI_YAML);
    expect(await within(dialog).findByText(/OpenAPI 3/i)).toBeTruthy();
  });

  it("says so when the content is not recognised", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, "just some prose that is not a request");
    expect(await within(dialog).findByText(/not recognised/i)).toBeTruthy();
  });
});

describe("preview", () => {
  it("counts what would be created without writing anything", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));

    // 1 collection, 1 folder, 2 requests, 1 variable.
    const counts = within(dialog).getByText("Collections").closest("dl")!;
    expect(within(counts).getByText("Folders")).toBeTruthy();
    expect(within(counts).getAllByText("1").length).toBeGreaterThan(0);
    expect(within(counts).getByText("2")).toBeTruthy();

    // Nothing has been persisted yet.
    expect(backend.collections).toHaveLength(0);
    expect(backend.requests).toHaveLength(0);
  });

  it("shows the tree that would be created", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));

    expect(within(dialog).getByText("Shop API")).toBeTruthy();
    expect(within(dialog).getByText("Products")).toBeTruthy();
    expect(within(dialog).getByText(/GET Ping/)).toBeTruthy();
  });

  it("reports an unparseable file instead of crashing", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, '{"info": {"name": "broken"');
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    expect(await within(dialog).findByText(/could not be parsed/i)).toBeTruthy();
  });
});

describe("importing", () => {
  it("writes a Postman collection with its hierarchy", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(backend.requests).toHaveLength(2));

    expect(backend.collections[0].name).toBe("Shop API");
    expect(backend.folders).toHaveLength(1);
    expect(backend.folders[0].name).toBe("Products");

    // The nested request keeps its folder; the root one does not.
    const nested = backend.requests.find((r) => r.name === "List products")!;
    const root = backend.requests.find((r) => r.name === "Ping")!;
    expect(nested.folderId).toBe(backend.folders[0].id);
    expect(root.folderId).toBeNull();

    // The collection's variables go onto the collection, not into an
    // environment somebody would then have to select.
    expect(backend.environments).toHaveLength(0);
    const layer = backend.collectionLayers[backend.collections[0].id as string];
    expect((layer.variables as { name: string }[]).length).toBeGreaterThan(0);
  });

  it("writes a cURL command as a single request with its auth", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, CURL);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(backend.requests).toHaveLength(1));

    const request = backend.requests[0];
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://api.example.com/users");
    expect((request.auth as { type: string; token: string }).type).toBe("bearer");
    expect((request.auth as { token: string }).token).toBe("{{token}}");
    expect((request.body as { raw: string }).raw).toBe('{"name":"Test"}');
  });

  it("writes an OpenAPI document with a baseUrl variable", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, OPENAPI_YAML);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(backend.requests).toHaveLength(1));

    expect(backend.requests[0].url).toBe("{{baseUrl}}/items");
    const layer = backend.collectionLayers[backend.collections[0].id as string];
    const variables = layer.variables as { name: string; value: string }[];
    expect(variables[0]).toMatchObject({
      name: "baseUrl",
      value: "https://items.example.com",
    });
  });

  it("shows a report of what was created", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    expect(await within(dialog).findByText(/imported successfully/i)).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: /done/i })).toBeTruthy();
  });

  it("does not disturb collections that already exist", async () => {
    const user = await boot();
    backend.collections.push({
      id: "existing",
      workspaceId: "ws-1",
      name: "My work",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(backend.collections).toHaveLength(2));
    expect(backend.collections[0].name).toBe("My work");
  });

  it("renames an imported collection that clashes with an existing name", async () => {
    const user = await boot();
    backend.collections.push({
      id: "existing",
      workspaceId: "ws-1",
      name: "Shop API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    });
    await useLibraryStore.getState().refreshTree();

    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(backend.collections).toHaveLength(2));
    expect(backend.collections[1].name).toBe("Shop API (2)");
  });

  it("shows the imported collection in the sidebar afterwards", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, POSTMAN);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(backend.requests).toHaveLength(2));
    await user.click(within(dialog).getByRole("button", { name: /done/i }));

    expect(await screen.findByText("Shop API")).toBeTruthy();
  });
});

describe("warnings", () => {
  it("lists what could not be carried over", async () => {
    const withScript = JSON.stringify({
      info: {
        name: "Scripted",
        schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
      },
      item: [
        {
          name: "X",
          request: { method: "GET", url: "https://a.dev" },
          event: [{ listen: "test", script: { exec: ["pm.test('ok');"] } }],
        },
      ],
    });

    const user = await boot();
    const dialog = await pasteImport(user, withScript);
    await user.click(within(dialog).getByRole("button", { name: /continue/i }));

    expect(within(dialog).getByText(/1 warning/i)).toBeTruthy();
    expect(within(dialog).getByText(/test script was not imported/i)).toBeTruthy();
  });
});

/**
 * A file drag the window-wide listener will accept.
 *
 * jsdom has no DataTransfer, and its DragEvent does not carry one, so the
 * payload is the shape the listener actually reads: `types` and `files`.
 */
function dispatchFileDrag(type: string, files: File[] = []) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      types: files.length > 0 ? ["Files"] : [],
      files,
      dropEffect: "none",
    },
  });
  window.dispatchEvent(event);
}

describe("drop anywhere", () => {
  it("shows a drop cue when a file is held over the window", async () => {
    await boot();
    dispatchFileDrag("dragenter", [new File(["{}"], "collection.json", { type: "application/json" })]);
    expect((await screen.findByRole("status")).textContent).toMatch(/drop to import/i);
  });

  it("opens Smart Import on a drop without using the Import button", async () => {
    await boot();
    const file = new File([POSTMAN], "shop.json", { type: "application/json" });
    dispatchFileDrag("drop", [file]);

    const dialog = await screen.findByRole("dialog", { name: /smart import/i });
    expect(await within(dialog).findByText("Shop API")).toBeTruthy();
    // Recognised content skips the paste box and lands on the preview.
    expect(within(dialog).getByRole("button", { name: /^import$/i })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /continue/i })).toBeNull();
  });

  it("still names an unrecognised file instead of importing it", async () => {
    await boot();
    const file = new File(["just some prose that is not a request"], "notes.txt", {
      type: "text/plain",
    });
    dispatchFileDrag("drop", [file]);

    const dialog = await screen.findByRole("dialog", { name: /smart import/i });
    expect(await within(dialog).findByText(/not recognised/i)).toBeTruthy();
    expect(backend.collections).toHaveLength(0);
  });
});
