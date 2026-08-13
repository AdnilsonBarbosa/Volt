/**
 * Inline variables: highlighting in place, editing from a popover, and
 * autocomplete — without breaking ordinary text editing.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import { useRuntimeStore } from "./store/runtimeStore";
import type { Environment, EnvironmentVariable } from "./core/storage";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let environments: Environment[] = [];
let savedTo: { id: string; variables: EnvironmentVariable[] } | null = null;

/** The layers, which are rows of the same shape but never in the list. */
let globals: Environment | null = null;
let collectionLayers: Record<string, Environment> = {};

const variable = (
  name: string,
  value: string,
  secret = false,
  enabled = true,
): EnvironmentVariable => ({ id: `v-${name}`, name, value, secret, enabled, sortOrder: 0 });

function environment(variables: EnvironmentVariable[], name = "Bolsa - Pedido"): Environment {
  return {
    id: "env-1",
    workspaceId: "ws-1",
    name,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    variables,
  };
}

function handle(cmd: string, args: Record<string, unknown>): unknown {
  switch (cmd) {
    case "app_info":
      return {
        version: "0.1.0",
        channel: "stable",
        build: "1",
        logFile: null,
        databaseFile: null,
        secretStore: "Windows Credential Manager",
        schemaVersion: 3,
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
        schemaVersion: 3,
        storageWarning: null,
        environments,
        activeEnvironmentId: environments[0]?.id ?? null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "load_workspace_tree":
      return { collections: [], folders: [], requests: [] };
    case "list_environments":
      return environments;

    case "get_globals": {
      if (!globals) {
        globals = environment([], "Globals");
        globals.id = "layer-globals";
      }
      return globals;
    }
    case "get_collection_variables": {
      const id = args.collectionId as string;
      if (!collectionLayers[id]) {
        const layer = environment([], "Collection variables");
        layer.id = `layer-${id}`;
        collectionLayers[id] = layer;
      }
      return collectionLayers[id];
    }

    case "create_environment": {
      const created = environment([], args.name as string);
      created.id = "env-new";
      environments = [...environments, created];
      return created;
    }
    case "set_environment_variables": {
      savedTo = { id: args.id as string, variables: args.variables as EnvironmentVariable[] };
      // One command saves an environment or a layer, whichever holds the id.
      const existing =
        environments.find((e) => e.id === args.id) ??
        (globals?.id === args.id ? globals : null) ??
        Object.values(collectionLayers).find((l) => l.id === args.id)!;
      const updated = {
        ...existing,
        variables: (args.variables as EnvironmentVariable[]).map((v) => ({
          ...v,
          // Secrets come back blank: the value lives in the OS vault.
          value: v.secret ? "" : v.value,
        })),
        updatedAt: Date.now(),
      };
      environments = environments.map((e) => (e.id === args.id ? updated : e));
      if (globals?.id === args.id) globals = updated;
      for (const [key, layer] of Object.entries(collectionLayers)) {
        if (layer.id === args.id) collectionLayers[key] = updated;
      }
      return updated;
    }
    case "preview_variables": {
      const text = args.text as string;
      const unresolved: string[] = [];
      // The same layers the backend stacks, in the same order: the environment
      // wins, then the collection, then the globals.
      const layers = [
        environments.find((e) => e.id === args.environmentId),
        collectionLayers[args.collectionId as string],
        args.workspaceId ? globals : null,
      ];
      const resolved = text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, name: string) => {
        const found = layers
          .flatMap((layer) => layer?.variables ?? [])
          .find((v) => v.name === name && v.enabled);
        if (!found) {
          unresolved.push(name);
          return whole;
        }
        return found.secret ? "••••••" : found.value;
      });
      return { text: resolved, unresolved, usedSecrets: [] };
    }
    case "list_history":
      return [];
    default:
      return null;
  }
}

beforeEach(() => {
  environments = [];
  savedTo = null;
  globals = null;
  collectionLayers = {};

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handle(cmd, args ?? {})),
  );

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useRuntimeStore.getState().clear();
  useLibraryStore.setState({
    ready: false,
    workspaces: [],
    activeWorkspaceId: null,
    environments: [],
    activeEnvironmentId: null,
    editingEnvironmentId: null,
    globals: null,
    collectionVariables: {},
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
  return user;
}

/** Opens a request and pastes a URL (typing `{{` would be read as an escape). */
async function openWithUrl(user: ReturnType<typeof userEvent.setup>, url: string) {
  const topBar = screen.getByRole("banner");
  await user.click(within(topBar).getByRole("button", { name: /new request/i }));
  const input = await screen.findByPlaceholderText(/enter request url/i);
  await user.click(input);
  if (url !== "") await user.paste(url);
  return input as HTMLInputElement;
}

const urlInput = () => screen.getByPlaceholderText(/enter request url/i) as HTMLInputElement;

/** The chip for one variable, from the highlight layer. */
const chip = (name: string) =>
  screen.getByRole("button", { name: new RegExp(`variable ${name}$`, "i") });

// ---------------------------------------------------------------------------
// Highlighting
// ---------------------------------------------------------------------------

describe("highlighting", () => {
  it("marks each variable in the URL without changing the text", async () => {
    environments = [
      environment([variable("baseUrl", "http://localhost:8087/api"), variable("numeroProcesso", "1")]),
    ];

    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido/{{numeroProcesso}}");

    // The stored value is untouched — this is the whole point.
    expect(urlInput().value).toBe("{{baseUrl}}/pedido/{{numeroProcesso}}");

    expect(chip("baseUrl").className).toContain("vchip-resolved");
    expect(chip("numeroProcesso").className).toContain("vchip-resolved");
  });

  it("shows the literal braces, so the text lines up with the field", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/x");

    // The chip renders `{{baseUrl}}`, never the resolved value: the overlay
    // must match the input character for character.
    expect(chip("baseUrl").textContent).toContain("{{baseUrl}}");
    expect(chip("baseUrl").textContent).not.toContain("localhost");
  });

  it("marks an undefined variable as missing", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/{{tipoDocumentoId}}");

    expect(chip("baseUrl").className).toContain("vchip-resolved");
    expect(chip("tipoDocumentoId").className).toContain("vchip-unresolved");
  });

  it("marks a secret as secret rather than showing it", async () => {
    environments = [environment([variable("token", "", true)])];
    const user = await boot();
    await openWithUrl(user, "{{token}}");

    expect(chip("token").className).toContain("vchip-secret");
  });

  it("repaints when the environment gains the missing variable", async () => {
    environments = [environment([])];
    const user = await boot();
    await openWithUrl(user, "{{tipoDocumentoId}}");

    expect(chip("tipoDocumentoId").className).toContain("vchip-unresolved");

    // What creating it from the popover ends up doing.
    await useLibraryStore.getState().saveEnvironmentVariables("env-1", [
      { ...variable("tipoDocumentoId", "10"), secretDirty: false },
    ]);

    await waitFor(() =>
      expect(chip("tipoDocumentoId").className).toContain("vchip-resolved"),
    );
  });
});

describe("tooltips", () => {
  it("names the value and the environment", async () => {
    environments = [environment([variable("numeroProcesso", "1")], "Bolsa - Pedido")];
    const user = await boot();
    await openWithUrl(user, "{{numeroProcesso}}");

    const title = chip("numeroProcesso").getAttribute("title") ?? "";
    expect(title).toContain("numeroProcesso");
    expect(title).toContain("Value: 1");
    expect(title).toContain("Bolsa - Pedido");
  });

  it("masks a secret's value", async () => {
    environments = [environment([variable("token", "", true)])];
    const user = await boot();
    await openWithUrl(user, "{{token}}");

    const title = chip("token").getAttribute("title") ?? "";
    expect(title).toContain("token");
    expect(title).toMatch(/•+/);
  });

  it("says a missing variable was not found", async () => {
    environments = [environment([])];
    const user = await boot();
    await openWithUrl(user, "{{tipoDocumentoId}}");

    expect(chip("tipoDocumentoId").getAttribute("title") ?? "").toMatch(/not found/i);
  });
});

// ---------------------------------------------------------------------------
// The popover
// ---------------------------------------------------------------------------

describe("editing from the popover", () => {
  it("opens next to the variable, showing its current value", async () => {
    environments = [
      environment([variable("baseUrl", "http://localhost:8087/api")], "Bolsa - Pedido"),
    ];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    await user.click(chip("baseUrl"));

    const popover = await screen.findByRole("dialog", { name: /variable baseUrl/i });
    expect(within(popover).getByDisplayValue("http://localhost:8087/api")).toBeTruthy();
    expect(within(popover).getByDisplayValue("Bolsa - Pedido")).toBeTruthy();
  });

  it("saves a new value to the environment", async () => {
    environments = [environment([variable("baseUrl", "http://localhost:8087/api")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    await user.click(chip("baseUrl"));
    const popover = await screen.findByRole("dialog");

    const field = within(popover).getByDisplayValue("http://localhost:8087/api");
    await user.clear(field);
    await user.type(field, "https://prod.example.com");
    await user.click(within(popover).getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(savedTo).not.toBeNull());
    expect(savedTo?.variables.find((v) => v.name === "baseUrl")?.value).toBe(
      "https://prod.example.com",
    );

    // The request itself is never rewritten.
    expect(urlInput().value).toBe("{{baseUrl}}/pedido");
  });

  it("offers to create a variable that does not exist", async () => {
    environments = [environment([])];
    const user = await boot();
    await openWithUrl(user, "{{tipoDocumentoId}}");

    await user.click(chip("tipoDocumentoId"));
    const popover = await screen.findByRole("dialog");

    expect(within(popover).getByText(/not found/i)).toBeTruthy();

    await user.type(within(popover).getByRole("textbox"), "10");
    await user.click(within(popover).getByRole("button", { name: /create variable/i }));

    await waitFor(() => expect(savedTo).not.toBeNull());
    expect(savedTo?.variables.find((v) => v.name === "tipoDocumentoId")?.value).toBe("10");
  });

  it("resolves the variable immediately after creating it", async () => {
    environments = [environment([])];
    const user = await boot();
    await openWithUrl(user, "{{tipoDocumentoId}}");

    await user.click(chip("tipoDocumentoId"));
    const popover = await screen.findByRole("dialog");
    await user.type(within(popover).getByRole("textbox"), "10");
    await user.click(within(popover).getByRole("button", { name: /create variable/i }));

    await waitFor(() => expect(chip("tipoDocumentoId").className).toContain("vchip-resolved"));
  });

  /**
   * The layers as destinations.
   *
   * Offering only the environments meant that defining a variable started by
   * creating or selecting one — the exact step the layers exist to remove.
   */
  it("defines a variable with no environment selected at all", async () => {
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();

    await user.click(chip("baseUrl"));
    const popover = await screen.findByRole("dialog");

    const where = await within(popover).findByRole("combobox");
    await waitFor(() =>
      expect(within(where).getByRole("option", { name: /globals/i })).toBeTruthy(),
    );

    await user.type(within(popover).getByRole("textbox"), "https://a.dev");
    await user.click(within(popover).getByRole("button", { name: /create variable/i }));

    await waitFor(() => expect(savedTo).not.toBeNull());
    expect(savedTo?.id).toBe("layer-globals");
    expect(savedTo?.variables.find((v) => v.name === "baseUrl")?.value).toBe("https://a.dev");
    // And no environment was invented behind the user's back.
    expect(useLibraryStore.getState().environments).toEqual([]);
  });

  it("resolves right away, still with nothing selected", async () => {
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    await user.click(chip("baseUrl"));
    const popover = await screen.findByRole("dialog");
    await within(popover).findByRole("combobox");
    await user.type(within(popover).getByRole("textbox"), "https://a.dev");
    await user.click(within(popover).getByRole("button", { name: /create variable/i }));

    await waitFor(() => expect(chip("baseUrl").className).toContain("vchip-resolved"));
    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();
  });

  it("puts it on the collection when the request belongs to one", async () => {
    environments = [environment([])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    // The tab now belongs to a collection, as a saved request does.
    const tab = useAppStore.getState().tabs[0];
    useAppStore.getState().replaceTabRequest(tab.id, tab.request, {
      requestId: "req-1",
      collectionId: "col-1",
      folderId: null,
    });

    await user.click(chip("baseUrl"));
    const popover = await screen.findByRole("dialog");

    const where = await within(popover).findByRole("combobox");
    await waitFor(() =>
      expect(within(where).getByRole("option", { name: /this collection/i })).toBeTruthy(),
    );
    // The collection is the default: a `baseUrl` on a collection's request is
    // the case this whole arrangement was built for.
    expect((where as HTMLSelectElement).value).toBe("layer-col-1");

    await user.type(within(popover).getByRole("textbox"), "https://a.dev");
    await user.click(within(popover).getByRole("button", { name: /create variable/i }));

    await waitFor(() => expect(savedTo).not.toBeNull());
    expect(savedTo?.id).toBe("layer-col-1");
  });

  it("edits a variable where it already is, rather than moving it", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    const tab = useAppStore.getState().tabs[0];
    useAppStore.getState().replaceTabRequest(tab.id, tab.request, {
      requestId: "req-1",
      collectionId: "col-1",
      folderId: null,
    });

    await user.click(chip("baseUrl"));
    const popover = await screen.findByRole("dialog");
    const where = await within(popover).findByRole("combobox");

    // It lives in the environment, so that is what is offered — moving it to
    // the collection would leave the environment's copy shadowing the new one.
    expect((where as HTMLSelectElement).value).toBe("env-1");
  });

  it("never puts a secret's value into the form", async () => {
    environments = [environment([variable("token", "", true)])];
    const user = await boot();
    await openWithUrl(user, "{{token}}");

    await user.click(chip("token"));
    const popover = await screen.findByRole("dialog");

    // Blank, not a mask that would be saved back as the value.
    expect((within(popover).getByRole("textbox") as HTMLInputElement).value).toBe("");
  });

  it("closes on Escape without saving", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}");

    await user.click(chip("baseUrl"));
    await screen.findByRole("dialog");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(savedTo).toBeNull();
  });

  it("shows a captured value as read-only, since a run replaces it", async () => {
    environments = [environment([])];
    useRuntimeStore.getState().capture([{ name: "token", value: "abc-123", secret: false }]);

    const user = await boot();
    await openWithUrl(user, "{{token}}");

    await user.click(chip("token"));
    const popover = await screen.findByRole("dialog");

    expect(within(popover).getByText(/captured/i)).toBeTruthy();
    expect(within(popover).getByText("abc-123")).toBeTruthy();
    expect(within(popover).queryByRole("textbox")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------

describe("autocomplete", () => {
  it("opens on {{ and lists what is available", async () => {
    environments = [
      environment([variable("baseUrl", "http://localhost"), variable("numeroProcesso", "1")]),
    ];
    const user = await boot();
    await openWithUrl(user, "");

    await user.paste("{{");

    const list = await screen.findByRole("listbox", { name: /variables/i });
    expect(within(list).getByText("baseUrl")).toBeTruthy();
    expect(within(list).getByText("numeroProcesso")).toBeTruthy();
  });

  it("filters as the name is typed", async () => {
    environments = [
      environment([
        variable("tipoDocumentoId", "10"),
        variable("tipoPedido", "2"),
        variable("baseUrl", "x"),
      ]),
    ];
    const user = await boot();
    await openWithUrl(user, "");

    await user.paste("{{");
    await user.type(urlInput(), "tipo");

    const list = await screen.findByRole("listbox");
    expect(within(list).getByText("tipoDocumentoId")).toBeTruthy();
    expect(within(list).getByText("tipoPedido")).toBeTruthy();
    expect(within(list).queryByText("baseUrl")).toBeNull();
  });

  it("inserts the complete reference when one is chosen", async () => {
    environments = [environment([variable("tipoDocumentoId", "10")])];
    const user = await boot();
    await openWithUrl(user, "");

    await user.paste("{{tipo");
    const list = await screen.findByRole("listbox");
    await user.click(within(list).getByText("tipoDocumentoId"));

    await waitFor(() => expect(urlInput().value).toBe("{{tipoDocumentoId}}"));
  });

  it("offers to create a name that does not exist yet", async () => {
    environments = [environment([variable("baseUrl", "x")])];
    const user = await boot();
    await openWithUrl(user, "");

    await user.paste("{{novaVariavel");

    const list = await screen.findByRole("listbox");
    expect(within(list).getByText(/create/i)).toBeTruthy();
  });

  it("closes once the braces are closed", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "");

    await user.paste("{{");
    await screen.findByRole("listbox");

    await user.paste("baseUrl}}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });
});

// ---------------------------------------------------------------------------
// Ordinary editing must keep working
// ---------------------------------------------------------------------------

describe("the field still behaves like a text field", () => {
  it("keeps the caret where the user put it", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    const input = urlInput();
    input.setSelectionRange(11, 11);
    await user.keyboard("X");

    expect(input.value).toBe("{{baseUrl}}X/pedido");
  });

  it("supports select-all and replace", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido");

    await user.click(urlInput());
    await user.keyboard("{Control>}a{/Control}");
    await user.paste("https://plain.example.com");

    expect(urlInput().value).toBe("https://plain.example.com");
  });

  it("supports backspace across a variable", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}");

    await user.click(urlInput());
    await user.keyboard("{Backspace}{Backspace}");

    expect(urlInput().value).toBe("{{baseUrl");
  });

  it("keeps the whole text copyable, variables included", async () => {
    environments = [environment([variable("baseUrl", "http://localhost")])];
    const user = await boot();
    await openWithUrl(user, "{{baseUrl}}/pedido/{{id}}");

    const input = urlInput();
    input.select();
    // Selection covers the raw text, not a rendered version of it.
    expect(input.value.slice(input.selectionStart!, input.selectionEnd!)).toBe(
      "{{baseUrl}}/pedido/{{id}}",
    );
  });
});
