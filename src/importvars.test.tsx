/**
 * The reported bug, at the level the user experiences it: import a Postman
 * collection that uses `{{tipoDocumentoId}}`, then try to send a request.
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

class Backend {
  collections: Row[] = [];
  folders: Row[] = [];
  requests: Row[] = [];
  environments: Row[] = [];
  /** The collection layers, by collection id. Never in `environments`. */
  collectionLayers: Record<string, Row> = {};
  state: Record<string, string> = {};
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
          state: this.state,
          databasePath: "C:/volt.db",
          schemaVersion: 2,
          storageWarning: null,
          environments: this.environments,
          activeEnvironmentId: this.state.activeEnvironmentId || null,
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
          description: "",
          sortOrder: 0,
          createdAt: 0,
          updatedAt: 0,
        };
        this.collections.push(created);
        return created;
      }
      case "create_request": {
        const created = { id: this.id("req"), ...(args.input as object) };
        this.requests.push(created);
        return created;
      }
      case "get_request":
        return this.requests.find((r) => r.id === args.id);
      case "create_environment": {
        const created = {
          id: this.id("env"),
          workspaceId: "ws-1",
          name: args.name as string,
          sortOrder: 0,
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
      case "get_globals": {
        this.collectionLayers.globals ??= {
          id: "layer-globals",
          workspaceId: "ws-1",
          name: "Globals",
          sortOrder: 0,
          createdAt: 0,
          updatedAt: 0,
          variables: [],
        };
        return this.collectionLayers.globals;
      }
      case "set_environment_variables": {
        // One command saves an environment or a layer, whichever holds the id.
        const row =
          this.environments.find((e) => e.id === args.id) ??
          Object.values(this.collectionLayers).find((l) => l.id === args.id)!;
        row.variables = args.variables;
        return row;
      }
      case "set_app_state":
        this.state[args.key as string] = args.value as string;
        return null;
      case "list_history":
        return [];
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

const COLLECTION = JSON.stringify({
  info: {
    name: "Documentos",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  variable: [
    { key: "baseUrl", value: "https://api.example.com", type: "string" },
    { key: "tipoDocumentoId", value: "10", type: "string" },
  ],
  item: [
    {
      name: "Get tipo documento",
      request: {
        method: "GET",
        url: "{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}",
      },
    },
  ],
});

/** Collection whose requests use a variable nothing defines. */
const COLLECTION_MISSING_VARS = JSON.stringify({
  info: {
    name: "Documentos",
    schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
  },
  variable: [{ key: "baseUrl", value: "https://api.example.com" }],
  item: [
    {
      name: "Get tipo documento",
      request: { method: "GET", url: "{{baseUrl}}/tipos/{{tipoDocumentoId}}" },
    },
  ],
});

async function importText(user: ReturnType<typeof userEvent.setup>, content: string) {
  await user.click(screen.getByRole("button", { name: /import/i }));
  const dialog = await screen.findByRole("dialog", { name: /smart import/i });
  const textarea = within(dialog).getByRole("textbox");
  await user.click(textarea);
  await user.paste(content);
  await user.click(within(dialog).getByRole("button", { name: /continue/i }));
  await user.click(within(dialog).getByRole("button", { name: /^import$/i }));
  return dialog;
}

/**
 * A Postman collection's variables belong to the collection.
 *
 * Postman applies them whatever environment is selected, including none. Volt
 * used to import them into a new environment, so a freshly imported collection
 * showed every `{{variable}}` as missing until the user found and selected an
 * environment they had never asked for. They now land on the collection, which
 * is a layer that is always on and never selected.
 */
describe("importing a collection that uses variables", () => {
  /** The layer belonging to the collection the import created. */
  const layerOf = (index = 0) =>
    backend.collectionLayers[backend.collections[index].id as string];

  it("puts the collection variables on the collection", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.collections).toHaveLength(1));
    await waitFor(() => expect(layerOf()).toBeTruthy());

    const variables = layerOf().variables as { name: string; value: string }[];
    expect(variables.map((v) => v.name)).toEqual(["baseUrl", "tipoDocumentoId"]);
    expect(variables[1].value).toBe("10");
  });

  it("creates no environment, and selects nothing", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.collections).toHaveLength(1));
    await waitFor(() => expect(layerOf()).toBeTruthy());

    // Nothing to pick, nothing picked: opening a request just works.
    expect(backend.environments).toHaveLength(0);
    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();
    expect(backend.state.activeEnvironmentId).toBeUndefined();
  });

  it("keeps the template in the stored request", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.requests).toHaveLength(1));
    expect(backend.requests[0].url).toBe("{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}");
  });

  it("leaves the environment the user had already chosen alone", async () => {
    const user = await boot();
    backend.environments.push({
      id: "env-existing",
      workspaceId: "ws-1",
      name: "Mine",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
      variables: [],
    });
    await useLibraryStore.getState().refreshEnvironments();
    useLibraryStore.getState().selectEnvironment("env-existing");

    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.collections).toHaveLength(1));
    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-existing");
    expect(backend.environments).toHaveLength(1);
  });

  it("gives two imported collections their own baseUrl", async () => {
    const user = await boot();
    const first = await importText(user, COLLECTION);
    await waitFor(() => expect(backend.collections).toHaveLength(1));
    await user.click(within(first).getByRole("button", { name: /done/i }));

    const second = COLLECTION.replace("Documentos", "Pedidos").replace(
      "https://api.example.com",
      "https://b.dev",
    );
    await importText(user, second);
    await waitFor(() => expect(backend.collections).toHaveLength(2));
    await waitFor(() => expect(layerOf(1)).toBeTruthy());

    const urlOf = (index: number) =>
      (layerOf(index).variables as { name: string; value: string }[]).find(
        (v) => v.name === "baseUrl",
      )?.value;

    // The case the whole arrangement exists for: two collections, no switching.
    expect(urlOf(0)).toBe("https://api.example.com");
    expect(urlOf(1)).toBe("https://b.dev");
    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();
  });
});

describe("the import report", () => {
  it("counts the variables it imported", async () => {
    const user = await boot();
    const dialog = await importText(user, COLLECTION);

    expect(await within(dialog).findByText(/imported successfully/i)).toBeTruthy();
    const counts = within(dialog).getByText("Variables").closest("dl")!;
    expect(within(counts).getByText("2")).toBeTruthy();
  });

  it("names the variables that nothing defines", async () => {
    const user = await boot();
    const dialog = await importText(user, COLLECTION_MISSING_VARS);

    expect(await within(dialog).findByText(/unresolved/i)).toBeTruthy();
    expect(within(dialog).getByText("tipoDocumentoId")).toBeTruthy();
  });

  it("offers to create the missing variables", async () => {
    const user = await boot();
    const dialog = await importText(user, COLLECTION_MISSING_VARS);

    const create = await within(dialog).findByRole("button", { name: /create variable/i });
    await user.click(create);

    await waitFor(() => {
      const variables = backend.environments[0].variables as { name: string }[];
      expect(variables.map((v) => v.name)).toContain("tipoDocumentoId");
    });
  });

  it("says nothing about unresolved variables when there are none", async () => {
    const user = await boot();
    const dialog = await importText(user, COLLECTION);

    expect(await within(dialog).findByText(/imported successfully/i)).toBeTruthy();
    expect(within(dialog).queryByText(/unresolved/i)).toBeNull();
  });
});
