/**
 * Phase 3 UI tests: environments, the auth tab, and what the runner sends.
 *
 * The stores and components are real; only the IPC boundary is replaced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import type { Environment, EnvironmentVariable } from "./core/storage";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

// Written as escapes: a literal bullet is easy to mangle when tooling guesses
// the file encoding.
const BULLET = "•";
const PREVIEW_MASK = BULLET.repeat(6);
const FIELD_MASK = BULLET.repeat(10);

interface Call {
  cmd: string;
  args: Record<string, unknown>;
}

let calls: Call[] = [];
let environments: Environment[] = [];
let savedVariables: EnvironmentVariable[] | null = null;

/**
 * The layers under the selected environment.
 *
 * They are rows in the same table, which is why saving one goes through the
 * same command — but they are never in `environments`, because nothing should
 * be able to select them.
 */
let globals: Environment | null = null;
let collectionLayers: Record<string, Environment> = {};

function environment(id: string, name: string, variables: EnvironmentVariable[] = []): Environment {
  return {
    id,
    workspaceId: "ws-1",
    name,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    variables,
  };
}

function variable(
  name: string,
  value: string,
  secret = false,
  enabled = true,
): EnvironmentVariable {
  return { id: `v-${name}`, name, value, secret, enabled, sortOrder: 0 };
}

function handle(cmd: string, args: Record<string, unknown>): unknown {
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
        databasePath: "C:/volt.db",
        schemaVersion: 2,
        storageWarning: null,
        environments,
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "load_workspace_tree":
      return { collections: [], folders: [], requests: [] };
    case "list_environments":
      return environments;

    // Created on first read, as the real command does — there is no set-up
    // step for the globals, they exist because the workspace does.
    case "get_globals":
      globals ??= environment("layer-globals", "Globals");
      return globals;
    case "get_collection_variables": {
      const id = args.collectionId as string;
      collectionLayers[id] ??= environment(`layer-${id}`, "Collection");
      return collectionLayers[id];
    }

    case "create_environment": {
      const created = environment(`env-${environments.length + 1}`, args.name as string);
      environments = [...environments, created];
      return created;
    }
    // Returns null, exactly as the real command does: it is `Result<()>` in
    // Rust, and unit crosses the IPC boundary as JSON null.
    case "delete_environment":
      environments = environments.filter((e) => e.id !== args.id);
      return null;

    case "set_environment_variables": {
      savedVariables = args.variables as EnvironmentVariable[];
      // One command saves an environment or a layer; whichever holds the id.
      const existing =
        environments.find((e) => e.id === args.id) ??
        (globals?.id === args.id ? globals : null) ??
        Object.values(collectionLayers).find((l) => l.id === args.id)!;
      const updated = {
        ...existing,
        variables: savedVariables.map((v) => ({ ...v, value: v.secret ? "" : v.value })),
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
      const names = [...text.matchAll(/\{\{\s*([\w.-]+)\s*\}\}/g)].map((m) => m[1]);
      const env = environments.find((e) => e.id === args.environmentId);
      const unresolved = names.filter(
        (n) => !env?.variables.some((v) => v.name === n && v.enabled),
      );
      let resolved = text;
      for (const v of env?.variables ?? []) {
        if (!v.enabled) continue;
        resolved = resolved.split(`{{${v.name}}}`).join(v.secret ? PREVIEW_MASK : v.value);
      }
      return { text: resolved, unresolved, usedSecrets: [] };
    }
    case "execute_request":
      return {
        requestId: "r1",
        status: 200,
        statusText: "OK",
        httpVersion: "HTTP/2.0",
        headers: [],
        body: "{}",
        bodyBytes: 2,
        truncated: false,
        durationMs: 12,
        contentType: "application/json",
        finalUrl: "https://resolved.example.com/users",
        error: null,
      };
    case "list_history":
      return [];
    case "record_history":
      return null;
    case "set_app_state":
      return null;
    default:
      return null;
  }
}

beforeEach(() => {
  calls = [];
  environments = [];
  savedVariables = null;
  globals = null;
  collectionLayers = {};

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
    globals: null,
    collectionVariables: {},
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

async function openEnvironments(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /environments/i }));
}

/**
 * Types text containing `{{...}}`.
 *
 * `user.type` reads `{{` as the escape for a literal brace, so placeholders
 * have to be pasted instead.
 */
async function typeTemplate(
  user: ReturnType<typeof userEvent.setup>,
  element: HTMLElement,
  text: string,
) {
  await user.click(element);
  await user.paste(text);
}

/** The environment list, so a name there is not confused with the editor title. */
function environmentList() {
  return screen.getByRole("region", { name: "Environments" });
}

/**
 * Opens the full editor for one environment.
 *
 * The sidebar only navigates now: editing happens in the main area, reached
 * from the pencil on the row.
 */
async function openEditorFor(user: ReturnType<typeof userEvent.setup>, name: string) {
  await within(environmentList()).findByText(name);
  await user.click(screen.getByRole("button", { name: new RegExp(`edit ${name}`, "i") }));
}

/**
 * Picks an environment from the top bar.
 *
 * The picker is Volt's own dropdown, not a native select — the platform's
 * popup could not be styled — so choosing means opening it and clicking the
 * option, the same two steps a user takes.
 */
async function pickEnvironment(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox", { name: "Active environment" }));
  await user.click(await screen.findByRole("option", { name }));
}

async function openNewRequestTab(user: ReturnType<typeof userEvent.setup>) {
  const topBar = screen.getByRole("banner");
  await user.click(within(topBar).getByRole("button", { name: /new request/i }));
  await waitFor(() => expect(screen.getByPlaceholderText(/enter request url/i)).toBeTruthy());
}

const lastCall = (cmd: string) => [...calls].reverse().find((c) => c.cmd === cmd);

describe("environments", () => {
  it("shows an empty state and creates the first environment", async () => {
    const user = await boot();
    await openEnvironments(user);

    expect(await screen.findByText(/no environments yet/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /create environment/i }));

    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByLabelText(/name/i);
    await user.clear(input);
    await user.type(input, "Local");
    await user.click(within(dialog).getByRole("button", { name: /^create$/i }));

    await waitFor(() => expect(environments).toHaveLength(1));
    expect(environments[0].name).toBe("Local");
    // Creating one selects it.
    expect(useLibraryStore.getState().activeEnvironmentId).toBe(environments[0].id);
  });

  /**
   * Deleting is judged by what the user sees, not by what the backend was
   * asked to do. A command that succeeds while the list still shows the row
   * is a failure, and asserting on the mock's state would hide exactly that.
   */
  it("removes a deleted environment from the list", async () => {
    environments = [environment("env-1", "Local"), environment("env-2", "Staging")];
    const user = await boot();
    await openEnvironments(user);

    const row = await within(environmentList()).findByText("Staging");
    await user.pointer({ keys: "[MouseRight]", target: row });
    await user.click(await screen.findByRole("menuitem", { name: /delete/i }));

    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /delete environment/i }));

    await waitFor(() => expect(within(environmentList()).queryByText("Staging")).toBeNull());
    expect(within(environmentList()).getByText("Local")).toBeTruthy();
  });

  it("clears the selection when the active environment is deleted", async () => {
    environments = [environment("env-1", "Local")];
    const user = await boot();
    await openEnvironments(user);

    await user.click(await within(environmentList()).findByText("Local"));
    await waitFor(() => expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1"));

    const row = within(environmentList()).getByText("Local");
    await user.pointer({ keys: "[MouseRight]", target: row });
    await user.click(await screen.findByRole("menuitem", { name: /delete/i }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("button", { name: /delete environment/i }));

    // A dangling id would leave every {{variable}} resolving against nothing.
    await waitFor(() => expect(useLibraryStore.getState().activeEnvironmentId).toBeNull());
    expect(useLibraryStore.getState().environments).toHaveLength(0);
  });

  it("saves variables with their flags", async () => {
    environments = [environment("env-1", "Local")];
    const user = await boot();
    await openEnvironments(user);

    await openEditorFor(user, "Local");

    await user.click(screen.getByRole("button", { name: /^variable$/i }));
    const nameInput = (await screen.findAllByLabelText("Variable name"))[0];
    await user.type(nameInput, "baseUrl");
    const valueInput = screen.getAllByLabelText("Value")[0];
    await user.type(valueInput, "http://localhost:3000");

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(savedVariables).not.toBeNull());
    expect(savedVariables).toHaveLength(1);
    expect(savedVariables![0]).toMatchObject({
      name: "baseUrl",
      value: "http://localhost:3000",
      secret: false,
      enabled: true,
    });
  });

  it("masks a stored secret and does not resend its value", async () => {
    environments = [
      // A stored secret arrives with an empty value â€” the backend withholds it.
      environment("env-1", "Local", [variable("token", "", true)]),
    ];
    const user = await boot();
    await openEnvironments(user);
    await openEditorFor(user, "Local");

    const valueInput = screen.getByPlaceholderText("Stored securely") as HTMLInputElement;
    expect(valueInput.value).toBe(FIELD_MASK);
    expect(valueInput.type).toBe("password");

    // Saving without touching it must not blank the stored secret. Adding
    // another variable is enough to make the form dirty.
    await user.click(screen.getByRole("button", { name: /^variable$/i }));
    const nameInput = screen.getAllByLabelText("Variable name")[1];
    await user.type(nameInput, "baseUrl");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(savedVariables).not.toBeNull());
    const token = savedVariables!.find((v) => v.name === "token")!;
    expect(token.secretDirty).toBe(false);
    expect(token.value).toBe("");
  });

  it("marks a secret dirty once the user types a new value", async () => {
    environments = [environment("env-1", "Local", [variable("token", "", true)])];
    const user = await boot();
    await openEnvironments(user);
    await openEditorFor(user, "Local");

    const valueInput = screen.getByPlaceholderText("Stored securely");
    await user.click(valueInput);
    await user.type(valueInput, "new-token");

    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(savedVariables).not.toBeNull());
    const token = savedVariables!.find((v) => v.name === "token")!;
    expect(token.secretDirty).toBe(true);
    expect(token.value).toBe("new-token");
  });
});

/**
 * The layers under whichever environment is selected.
 *
 * This is the answer to "I have two environments and cannot select both": a
 * value that belongs to a collection lives on the collection, so one selected
 * environment is enough. The layers are edited like an environment and are
 * deliberately not selectable — there is nothing to switch.
 */
describe("variable layers", () => {
  it("offers the globals above the list, and reads them on first sight", async () => {
    environments = [environment("env-1", "Local")];
    const user = await boot();
    await openEnvironments(user);

    const row = await screen.findByRole("button", { name: /globals/i });
    expect(row).toBeTruthy();
    await waitFor(() => expect(lastCall("get_globals")).toBeTruthy());
    expect(lastCall("get_globals")!.args.workspaceId).toBe("ws-1");
  });

  it("opens the globals in the editor without selecting anything", async () => {
    environments = [environment("env-1", "Local")];
    globals = environment("layer-globals", "Globals", [variable("userAgent", "Volt")]);

    const user = await boot();
    await openEnvironments(user);
    await user.click(await screen.findByRole("button", { name: /globals/i }));

    // The editor is showing the globals' variables…
    expect(await screen.findByDisplayValue("userAgent")).toBeTruthy();
    expect(useLibraryStore.getState().editingEnvironmentId).toBe("layer-globals");
    // …and nothing was activated: they are on whatever is selected.
    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();
  });

  it("keeps the globals out of the picker, so they cannot be chosen by mistake", async () => {
    environments = [environment("env-1", "Local"), environment("env-2", "Staging")];
    globals = environment("layer-globals", "Globals", [variable("userAgent", "Volt")]);

    const user = await boot();
    await openEnvironments(user);
    await screen.findByRole("button", { name: /globals/i });

    await user.click(screen.getByRole("combobox", { name: "Active environment" }));
    const options = await screen.findAllByRole("option");
    expect(options.map((o) => o.textContent)).not.toContain("Globals");
  });

  it("saves a global through the same command an environment uses", async () => {
    environments = [environment("env-1", "Local")];
    globals = environment("layer-globals", "Globals", [variable("userAgent", "Volt")]);

    const user = await boot();
    await openEnvironments(user);
    await user.click(await screen.findByRole("button", { name: /globals/i }));

    const value = await screen.findByDisplayValue("Volt");
    await user.clear(value);
    await user.type(value, "Volt/0.1");
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(savedVariables).not.toBeNull());
    expect(lastCall("set_environment_variables")!.args.id).toBe("layer-globals");
    expect(savedVariables!.find((v) => v.name === "userAgent")!.value).toBe("Volt/0.1");
    // And it is still not an environment.
    expect(useLibraryStore.getState().environments.map((e) => e.name)).toEqual(["Local"]);
  });
});

describe("environment selection", () => {
  it("passes the active environment to the backend when sending", async () => {
    environments = [environment("env-1", "Local", [variable("baseUrl", "https://dev.example.com")])];
    const user = await boot();

    await pickEnvironment(user, "Local");
    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1");

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "{{baseUrl}}/users");
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(lastCall("execute_request")).toBeTruthy());
    const call = lastCall("execute_request")!;
    expect(call.args.environmentId).toBe("env-1");
    // The URL goes over unresolved: the backend substitutes.
    expect((call.args.spec as { url: string }).url).toBe("{{baseUrl}}/users");
  });

  it("leaves the editor text alone when the environment changes", async () => {
    environments = [
      environment("env-1", "Development", [variable("baseUrl", "https://dev.example.com")]),
      environment("env-2", "Production", [variable("baseUrl", "https://api.example.com")]),
    ];
    const user = await boot();

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "{{baseUrl}}/users");

    await pickEnvironment(user, "Development");
    expect(useAppStore.getState().tabs[0].request.url).toBe("{{baseUrl}}/users");

    await pickEnvironment(user, "Production");
    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-2");
    expect(useAppStore.getState().tabs[0].request.url).toBe("{{baseUrl}}/users");
  });

  it("records history with the unresolved URL, never the resolved one", async () => {
    environments = [environment("env-1", "Local", [variable("baseUrl", "https://dev.example.com")])];
    const user = await boot();
    await pickEnvironment(user, "Local");

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "{{baseUrl}}/users");
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(lastCall("record_history")).toBeTruthy());
    const input = lastCall("record_history")!.args.input as { url: string };
    expect(input.url).toBe("{{baseUrl}}/users");
    expect(input.url).not.toContain("resolved.example.com");
  });
});

describe("variable preview", () => {
  it("shows the resolved value under the URL bar", async () => {
    environments = [environment("env-1", "Local", [variable("baseUrl", "http://localhost:8080")])];
    const user = await boot();
    await pickEnvironment(user, "Local");

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "{{baseUrl}}/users");

    expect(await screen.findByText("http://localhost:8080/users")).toBeTruthy();
  });

  it("refuses to call the request ready when a variable has no value", async () => {
    environments = [environment("env-1", "Local")];
    const user = await boot();
    await pickEnvironment(user, "Local");

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "{{missing}}/users");

    expect(await screen.findByText(/not ready to send/i)).toBeTruthy();
    expect(screen.getByText(/1 variable still needs a value/i)).toBeTruthy();
    // The variable is marked in the URL itself, and clicking it creates one.
    expect(screen.getByRole("button", { name: /create variable missing/i })).toBeTruthy();
  });

  it("never reveals a secret in the preview", async () => {
    environments = [environment("env-1", "Local", [variable("token", "", true)])];
    const user = await boot();
    await pickEnvironment(user, "Local");

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "https://a.dev?t={{token}}");

    // The mask sits inside the resolved URL, so match on a substring.
    const preview = await screen.findByText((_, element) =>
      (element?.className ?? "") === "var-preview-value",
    );
    expect(preview.textContent).toContain(PREVIEW_MASK);
    expect(preview.textContent).not.toContain("token");
  });
});

describe("authorization", () => {
  async function openAuthTab(user: ReturnType<typeof userEvent.setup>) {
    await openNewRequestTab(user);
    await user.click(screen.getByRole("tab", { name: /authorization/i }));
  }

  it("defaults to inheriting from the collection", async () => {
    // The same default Postman has: a request saved into a collection that
    // defines a token sends it without being told to.
    const user = await boot();
    await openAuthTab(user);

    expect(useAppStore.getState().tabs[0].request.auth.type).toBe("inherit");
  });

  it("says so when an inheriting request has no collection behind it", async () => {
    // A new tab is not in a collection yet. Reading "Inherit" and sending no
    // Authorization header looks like a bug unless the tab says why.
    const user = await boot();
    await openAuthTab(user);

    expect(screen.getByText(/not been saved into a collection/i)).toBeTruthy();
  });

  it("sends nothing when the type is set to none", async () => {
    const user = await boot();
    await openAuthTab(user);

    await user.selectOptions(screen.getByLabelText(/^type$/i), "none");

    expect(screen.getByText(/sent without an Authorization header/i)).toBeTruthy();
    expect(useAppStore.getState().tabs[0].request.auth.type).toBe("none");
  });

  it("collects basic credentials", async () => {
    const user = await boot();
    await openAuthTab(user);

    await user.selectOptions(screen.getByLabelText(/^type$/i), "basic");
    await user.type(screen.getByPlaceholderText("user"), "volt");
    await user.type(screen.getByPlaceholderText(/password or/i), "s3cret");

    const auth = useAppStore.getState().tabs[0].request.auth;
    expect(auth).toMatchObject({ type: "basic", username: "volt", password: "s3cret" });
  });

  it("masks a typed password until revealed", async () => {
    const user = await boot();
    await openAuthTab(user);
    await user.selectOptions(screen.getByLabelText(/^type$/i), "basic");

    const password = screen.getByPlaceholderText(/password or/i) as HTMLInputElement;
    await user.type(password, "s3cret");
    expect(password.type).toBe("password");

    await user.click(screen.getByRole("button", { name: /show value/i }));
    expect((screen.getByPlaceholderText(/password or/i) as HTMLInputElement).type).toBe("text");
  });

  it("shows a variable reference in the clear, since it is not itself a secret", async () => {
    const user = await boot();
    await openAuthTab(user);
    await user.selectOptions(screen.getByLabelText(/^type$/i), "bearer");

    const token = screen.getByPlaceholderText(/token or/i) as HTMLInputElement;
    await typeTemplate(user, token, "{{token}}");
    expect(token.type).toBe("text");
  });

  it("sends the auth config alongside the request", async () => {
    const user = await boot();
    await openAuthTab(user);

    await user.selectOptions(screen.getByLabelText(/^type$/i), "bearer");
    await typeTemplate(user, screen.getByPlaceholderText(/token or/i), "{{token}}");

    await user.click(screen.getByRole("tab", { name: /params/i }));
    await user.type(screen.getByPlaceholderText(/enter request url/i), "https://api.dev/users");
    await user.click(screen.getByRole("button", { name: /^send$/i }));

    await waitFor(() => expect(lastCall("execute_request")).toBeTruthy());
    const auth = lastCall("execute_request")!.args.auth as { type: string; token: string };
    expect(auth.type).toBe("bearer");
    expect(auth.token).toBe("{{token}}");
  });

  it("offers api key placement in a header or the query string", async () => {
    const user = await boot();
    await openAuthTab(user);

    await user.selectOptions(screen.getByLabelText(/^type$/i), "apikey");
    await user.type(screen.getByPlaceholderText("X-API-Key"), "X-API-Key");
    await typeTemplate(user, screen.getByPlaceholderText(/value or/i), "{{apiKey}}");
    await user.selectOptions(screen.getByLabelText(/add to/i), "query");

    expect(useAppStore.getState().tabs[0].request.auth).toMatchObject({
      type: "apikey",
      apiKeyName: "X-API-Key",
      apiKeyValue: "{{apiKey}}",
      apiKeyLocation: "query",
    });
  });
});

