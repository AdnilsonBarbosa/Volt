/**
 * Exporting a collection, driven through the UI.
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
let environments: Row[] = [];
let activeEnvironmentId: string | null = null;
/** Request ids that fail to load, to test partial exports. */
let unreadable = new Set<string>();

function savedRequest(
  id: string,
  name: string,
  collectionId: string,
  folderId: string | null,
  sortOrder: number,
  patch: Record<string, unknown> = {},
): Row {
  return {
    id,
    collectionId,
    folderId,
    name,
    method: "GET",
    url: `https://api.example.com/${id}`,
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    settings: { timeoutMs: 30000, followRedirects: true },
    auth: {
      type: "none",
      username: "",
      password: "",
      token: "",
      apiKeyName: "",
      apiKeyValue: "",
      apiKeyLocation: "header",
    },
    sortOrder,
    createdAt: 0,
    updatedAt: 0,
    ...patch,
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
        workspaces: [
          { id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 },
        ],
        activeWorkspaceId: "ws-1",
        state: {},
        databasePath: null,
        schemaVersion: 2,
        storageWarning: null,
        environments,
        activeEnvironmentId,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "list_environments":
      return environments;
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
    case "get_request": {
      if (unreadable.has(args.id as string)) throw new Error("gone");
      return requests.find((r) => r.id === args.id);
    }
    case "list_history":
      return [];
    default:
      return null;
  }
}

beforeEach(() => {
  collections = [
    {
      id: "c1",
      workspaceId: "ws-1",
      name: "Billing API",
      description: "Invoices",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ];
  folders = [
    {
      id: "f1",
      collectionId: "c1",
      parentFolderId: null,
      name: "Invoices",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ];
  requests = [
    savedRequest("ping", "Ping", "c1", null, 0),
    savedRequest("create", "Create invoice", "c1", "f1", 0, {
      method: "POST",
      url: "{{baseUrl}}/invoices",
      headers: [{ id: "h1", key: "Accept", value: "application/json", enabled: true }],
      body: { type: "json", raw: '{"amount":10}', form: [] },
    }),
  ];
  environments = [];
  activeEnvironmentId = null;
  unreadable = new Set();

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    handle(cmd, args ?? {}),
  );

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
  await waitFor(() => expect(screen.getByText("Billing API")).toBeTruthy());
  return user;
}

async function openExport(user: ReturnType<typeof userEvent.setup>) {
  await user.pointer({ keys: "[MouseRight]", target: screen.getByText("Billing API") });
  await user.click(await screen.findByRole("menuitem", { name: /export/i }));
  return waitFor(() => screen.getByRole("dialog", { name: /export collection/i }));
}

/** The preview is virtualised, so the text is read from the store, not the DOM. */
function previewFilename(dialog: HTMLElement): string {
  return within(dialog).getByText(/\.(json|sh|md|html)$/).textContent ?? "";
}

describe("exporting a collection", () => {
  it("offers data and documentation formats, with Fogo's own selected", async () => {
    const user = await boot();
    const dialog = await openExport(user);

    const options = within(dialog).getAllByRole("radio");
    expect(options.map((o) => o.textContent)).toEqual([
      expect.stringContaining("Fogo collection"),
      expect.stringContaining("Postman"),
      expect.stringContaining("cURL"),
      expect.stringContaining("Markdown"),
      expect.stringContaining("HTML"),
    ]);
    expect(options[0].getAttribute("aria-checked")).toBe("true");
    expect(within(dialog).getByText("Documentation")).toBeTruthy();
  });

  it("names the file after the collection and the format", async () => {
    const user = await boot();
    const dialog = await openExport(user);

    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.fogo.json"));

    await user.click(within(dialog).getByRole("radio", { name: /postman/i }));
    await waitFor(() =>
      expect(previewFilename(dialog)).toBe("billing-api.postman_collection.json"),
    );

    await user.click(within(dialog).getByRole("radio", { name: /curl/i }));
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.sh"));

    await user.click(within(dialog).getByRole("radio", { name: /markdown/i }));
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.md"));

    await user.click(within(dialog).getByRole("radio", { name: /html/i }));
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.html"));
  });

  it("generates documentation covering every request", async () => {
    const user = await boot();
    const dialog = await openExport(user);
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.fogo.json"));

    await user.click(within(dialog).getByRole("radio", { name: /markdown/i }));
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.md"));

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(dialog).getByRole("button", { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());

    const doc = writeText.mock.calls[0][0] as string;
    expect(doc.startsWith("# Billing API")).toBe(true);
    expect(doc).toContain("Ping");
    expect(doc).toContain("Create invoice");
    expect(doc).toContain("Invoices");
    // Every endpoint gets a runnable example.
    expect(doc).toContain("curl");
  });

  it("previews the file itself", async () => {
    const user = await boot();
    const dialog = await openExport(user);

    // Only the visible slice of a preview is ever in the DOM — that is the
    // point of the virtualised view — so this asserts on the opening lines.
    // The whole file is checked through the clipboard below.
    await waitFor(() => expect(within(dialog).getByText(/fogo\.collection/)).toBeTruthy());
    expect(within(dialog).getByText(/Billing API/)).toBeTruthy();
  });

  it("exports every request, in every folder", async () => {
    const user = await boot();
    const dialog = await openExport(user);
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.fogo.json"));

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(dialog).getByRole("button", { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());

    const parsed = JSON.parse(writeText.mock.calls[0][0] as string) as {
      collection: {
        requests: { name: string }[];
        folders: { name: string; requests: { name: string; method: string; url: string }[] }[];
      };
    };

    expect(parsed.collection.requests.map((r) => r.name)).toEqual(["Ping"]);
    expect(parsed.collection.folders[0].name).toBe("Invoices");

    const created = parsed.collection.folders[0].requests[0];
    expect(created).toMatchObject({
      name: "Create invoice",
      method: "POST",
      // Unresolved, as everywhere else: a resolved URL can carry a credential.
      url: "{{baseUrl}}/invoices",
    });
  });

  it("copies the file to the clipboard", async () => {
    const user = await boot();
    const dialog = await openExport(user);
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.fogo.json"));

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    await user.click(within(dialog).getByRole("button", { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());

    const text = writeText.mock.calls[0][0] as string;
    const parsed = JSON.parse(text) as { format: string; collection: { name: string } };
    expect(parsed.format).toBe("fogo.collection");
    expect(parsed.collection.name).toBe("Billing API");
  });

  it("never writes a secret's value into the file", async () => {
    environments = [
      {
        id: "e1",
        workspaceId: "ws-1",
        name: "Local",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
        variables: [
          {
            id: "v1",
            name: "baseUrl",
            value: "https://api.example.com",
            secret: false,
            enabled: true,
            sortOrder: 0,
          },
          {
            id: "v2",
            name: "token",
            // What the editor holds for a secret: the mask, never the value.
            value: "••••••••••",
            secret: true,
            enabled: true,
            sortOrder: 1,
          },
        ],
      },
    ];
    activeEnvironmentId = "e1";

    const user = await boot();
    const dialog = await openExport(user);
    await waitFor(() => expect(previewFilename(dialog)).toBe("billing-api.fogo.json"));

    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    await user.click(within(dialog).getByRole("button", { name: /copy/i }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());

    const text = writeText.mock.calls[0][0] as string;
    expect(text).not.toContain("••••");
    // The name is there so the file says what has to be filled in.
    expect(text).toContain("token");
    expect(text).toContain("https://api.example.com");
  });

  it("says how many requests could not be read instead of failing silently", async () => {
    unreadable = new Set(["create"]);

    const user = await boot();
    const dialog = await openExport(user);

    await waitFor(() =>
      expect(within(dialog).getByRole("alert").textContent).toMatch(
        /1 request could not be read/i,
      ),
    );
    expect(within(dialog).queryByText(/Create invoice/)).toBeNull();
  });

  it("closes without exporting anything", async () => {
    const user = await boot();
    const dialog = await openExport(user);

    await user.click(within(dialog).getByRole("button", { name: /^close$/i }));
    await waitFor(() => expect(useDialogStore.getState().current).toBeNull());
  });
});
