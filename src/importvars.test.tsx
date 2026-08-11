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
      case "set_environment_variables": {
        const env = this.environments.find((e) => e.id === args.id)!;
        env.variables = args.variables;
        return env;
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

describe("importing a collection that uses variables", () => {
  it("creates the environment holding the collection variables", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.environments).toHaveLength(1));
    const variables = backend.environments[0].variables as { name: string; value: string }[];
    expect(variables.map((v) => v.name)).toEqual(["baseUrl", "tipoDocumentoId"]);
    expect(variables[1].value).toBe("10");
  });

  it("activates the imported environment so the variables actually resolve", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.environments).toHaveLength(1));
    // Without this the requests import fine but every {{variable}} is
    // unresolved, which is exactly the reported bug.
    expect(useLibraryStore.getState().activeEnvironmentId).toBe(backend.environments[0].id);
  });

  it("remembers the selection across a restart", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.environments).toHaveLength(1));
    expect(backend.state.activeEnvironmentId).toBe(backend.environments[0].id);
  });

  it("keeps the template in the stored request", async () => {
    const user = await boot();
    await importText(user, COLLECTION);

    await waitFor(() => expect(backend.requests).toHaveLength(1));
    expect(backend.requests[0].url).toBe("{{baseUrl}}/tipos-documento/{{tipoDocumentoId}}");
  });

  it("does not steal an environment the user had already chosen", async () => {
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

    await waitFor(() => expect(backend.environments).toHaveLength(2));
    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-existing");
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
