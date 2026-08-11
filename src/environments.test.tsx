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
    case "create_environment": {
      const created = environment(`env-${environments.length + 1}`, args.name as string);
      environments = [...environments, created];
      return created;
    }
    case "set_environment_variables": {
      savedVariables = args.variables as EnvironmentVariable[];
      const updated = {
        ...environments.find((e) => e.id === args.id)!,
        variables: savedVariables.map((v) => ({ ...v, value: v.secret ? "" : v.value })),
        updatedAt: Date.now(),
      };
      environments = environments.map((e) => (e.id === args.id ? updated : e));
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

describe("environment selection", () => {
  it("passes the active environment to the backend when sending", async () => {
    environments = [environment("env-1", "Local", [variable("baseUrl", "https://dev.example.com")])];
    const user = await boot();

    const picker = screen.getByLabelText("Active environment") as HTMLSelectElement;
    await user.selectOptions(picker, "env-1");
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

    const picker = screen.getByLabelText("Active environment") as HTMLSelectElement;
    await user.selectOptions(picker, "env-1");
    expect(useAppStore.getState().tabs[0].request.url).toBe("{{baseUrl}}/users");

    await user.selectOptions(picker, "env-2");
    expect(useAppStore.getState().tabs[0].request.url).toBe("{{baseUrl}}/users");
  });

  it("records history with the unresolved URL, never the resolved one", async () => {
    environments = [environment("env-1", "Local", [variable("baseUrl", "https://dev.example.com")])];
    const user = await boot();
    await user.selectOptions(screen.getByLabelText("Active environment"), "env-1");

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
    await user.selectOptions(screen.getByLabelText("Active environment"), "env-1");

    await openNewRequestTab(user);
    await typeTemplate(user, screen.getByPlaceholderText(/enter request url/i), "{{baseUrl}}/users");

    expect(await screen.findByText("http://localhost:8080/users")).toBeTruthy();
  });

  it("refuses to call the request ready when a variable has no value", async () => {
    environments = [environment("env-1", "Local")];
    const user = await boot();
    await user.selectOptions(screen.getByLabelText("Active environment"), "env-1");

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
    await user.selectOptions(screen.getByLabelText("Active environment"), "env-1");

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

  it("defaults to no auth", async () => {
    const user = await boot();
    await openAuthTab(user);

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

