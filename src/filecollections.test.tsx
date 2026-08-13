/**
 * Collections as folders of files.
 *
 * The format itself is proved on the Rust side, against a real filesystem.
 * What is checked here is the part that lives in the window: that the folder
 * the user picks is the one that reaches the command, that a refusal is shown
 * rather than swallowed, and that what comes back is reported honestly.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "./store/settingsStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const openDialog = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: openDialog }));

interface Row {
  id: string;
  [key: string]: unknown;
}

let collections: Row[] = [];
/** Set to make the next folder command fail. */
let folderError: string | null = null;
/** What the folder commands were called with. */
let folderCalls: { cmd: string; args: Record<string, unknown> }[] = [];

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
        schemaVersion: 5,
        license: { plan: "free", source: "none", available: [], planned: [] },
      };
    case "bootstrap":
      return {
        workspaces: [{ id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 }],
        activeWorkspaceId: "ws-1",
        state: {},
        databasePath: null,
        schemaVersion: 5,
        storageWarning: null,
        environments: [],
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "load_workspace_tree":
      return { collections, folders: [], requests: [] };
    case "export_collection_folder":
    case "import_collection_folder": {
      folderCalls.push({ cmd, args });
      if (folderError) throw folderError;
      if (cmd === "import_collection_folder") {
        collections = [
          ...collections,
          {
            id: "c2",
            workspaceId: "ws-1",
            name: "From Git",
            description: "",
            sortOrder: 1,
            createdAt: 0,
            updatedAt: 0,
          },
        ];
      }
      return {
        collection: cmd === "import_collection_folder" ? "From Git" : "Test API",
        path: String(args.path ?? ""),
        folders: 1,
        requests: 3,
        environments: 1,
        warnings: [],
      };
    }
    case "default_collection_folder":
      folderCalls.push({ cmd, args });
      return "C:/Users/barbo/Documents/Volt Collections/test-api";
    case "list_environments":
      return [];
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
  folderError = null;
  folderCalls = [];

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) => handle(cmd, args ?? {}));
  openDialog.mockReset();
  openDialog.mockResolvedValue("C:/repos/my-api");

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, plan: "free", loaded: true });
  useDialogStore.setState({ current: null });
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
});

async function boot() {
  render(<App />);
  const user = userEvent.setup();
  await waitFor(() => expect(useLibraryStore.getState().ready).toBe(true));
  await waitFor(() => expect(screen.getByText("Test API")).toBeTruthy());
  return user;
}

describe("saving a collection to a folder", () => {
  /** Right-clicks the collection and picks one of its menu entries. */
  const menu = async (user: Awaited<ReturnType<typeof boot>>, name: RegExp) => {
    await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Test API") });
    await user.click(await screen.findByRole("menuitem", { name }));
  };

  it("is offered on the collection, with and without choosing", async () => {
    const user = await boot();
    await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Test API") });

    expect(await screen.findByRole("menuitem", { name: /^save to folder$/i })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /save to another folder/i })).toBeTruthy();
  });

  it("asks nobody anything the first time", async () => {
    // The complaint that changed this: having to pick a folder before Volt
    // would write anything, when it knows perfectly well where to put it.
    const user = await boot();
    await menu(user, /^save to folder$/i);

    await waitFor(() => expect(folderCalls).toHaveLength(2));
    expect(folderCalls[0].cmd).toBe("default_collection_folder");
    expect(folderCalls[1]).toEqual({
      cmd: "export_collection_folder",
      args: { id: "c1", path: "C:/Users/barbo/Documents/Volt Collections/test-api" },
    });
    expect(openDialog).not.toHaveBeenCalled();
  });

  it("passes the configured collections folder along", async () => {
    const user = await boot();
    // After boot: hydrating the settings on startup would overwrite it.
    useSettingsStore.setState({ collectionsRoot: "D:/repos" });
    await menu(user, /^save to folder$/i);

    await waitFor(() => expect(folderCalls.length).toBeGreaterThan(0));
    expect(folderCalls[0].args).toEqual({ id: "c1", root: "D:/repos" });
  });

  it("reuses the folder a collection already has", async () => {
    collections = [{ ...collections[0], folderPath: "C:/repos/existing" }];
    const user = await boot();
    await menu(user, /^save to folder$/i);

    await waitFor(() => expect(folderCalls).toHaveLength(1));
    expect(folderCalls[0]).toEqual({
      cmd: "export_collection_folder",
      args: { id: "c1", path: "C:/repos/existing" },
    });
    expect(openDialog).not.toHaveBeenCalled();
  });

  it("asks when the user says another folder", async () => {
    const user = await boot();
    await menu(user, /save to another folder/i);

    await waitFor(() => expect(folderCalls).toHaveLength(1));
    expect(folderCalls[0]).toEqual({
      cmd: "export_collection_folder",
      args: { id: "c1", path: "C:/repos/my-api" },
    });
  });

  it("says plainly that no credentials went into it", async () => {
    const user = await boot();
    await menu(user, /^save to folder$/i);

    expect(await screen.findByText(/no credentials were included/i)).toBeTruthy();
  });

  it("writes nothing when the picker is cancelled", async () => {
    openDialog.mockResolvedValue(null);
    const user = await boot();
    await menu(user, /save to another folder/i);

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(folderCalls).toHaveLength(0);
  });

  it("shows why a folder was refused", async () => {
    folderError = "That folder already holds something that is not a Volt collection.";
    const user = await boot();
    await menu(user, /^save to folder$/i);

    expect(await screen.findByText(/could not write the collection/i)).toBeTruthy();
  });
});

describe("opening a collection folder", () => {
  it("has a button of its own in the sidebar", async () => {
    await boot();
    expect(screen.getByRole("button", { name: /open a collection folder/i })).toBeTruthy();
  });

  it("imports the folder and shows the collection", async () => {
    const user = await boot();
    await user.click(screen.getByRole("button", { name: /open a collection folder/i }));

    await waitFor(() => expect(folderCalls).toHaveLength(1));
    expect(folderCalls[0]).toEqual({
      cmd: "import_collection_folder",
      args: { path: "C:/repos/my-api", workspaceId: "ws-1" },
    });

    expect(await screen.findByText("From Git")).toBeTruthy();
  });

  it("says the secret variables arrived empty", async () => {
    // The one thing a person has to do after importing, so it cannot be left
    // to be discovered by a request failing.
    const user = await boot();
    await user.click(screen.getByRole("button", { name: /open a collection folder/i }));

    expect(await screen.findByText(/secret variables came in empty/i)).toBeTruthy();
  });

  it("reports what was skipped rather than claiming a clean import", async () => {
    invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd === "import_collection_folder") {
        folderCalls.push({ cmd, args });
        return {
          collection: "From Git",
          path: "C:/repos/my-api",
          folders: 0,
          requests: 2,
          environments: 0,
          warnings: ["01-ping.json was skipped: expected value at line 1"],
        };
      }
      return handle(cmd, args ?? {});
    });

    const user = await boot();
    await user.click(screen.getByRole("button", { name: /open a collection folder/i }));

    expect(await screen.findByText(/01-ping\.json was skipped/i)).toBeTruthy();
  });
});

describe("what the sidebar shows", () => {
  it("keeps the two buttons apart", async () => {
    await boot();
    const toolbar = screen.getByRole("button", { name: /open a collection folder/i }).parentElement!;

    expect(within(toolbar).getByRole("button", { name: /open a collection folder/i })).toBeTruthy();
    expect(within(toolbar).getByTitle("New collection")).toBeTruthy();
  });
});
