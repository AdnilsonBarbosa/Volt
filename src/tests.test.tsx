/**
 * Assertions and captures, driven through the UI.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import { useRunnerStore } from "./store/runnerStore";
import { useRuntimeStore } from "./store/runtimeStore";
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
/** Body returned per request id; anything absent answers `{}`. */
let bodies: Record<string, string> = {};
let statuses: Record<string, number> = {};
/** Every execute_request payload, so what was sent can be asserted on. */
let sent: Record<string, unknown>[] = [];
let saved: Record<string, unknown>[] = [];
/** Environments the fake backend holds, so captures have somewhere to land. */
let environments: Row[] = [];
/** Every capture_to_environment payload. */
let captured: Record<string, unknown>[] = [];
/** Persisted UI state, so a test can stand in for a previous run. */
let appState: Record<string, string> = {};

function savedRequest(
  id: string,
  name: string,
  folderId: string | null,
  sortOrder: number,
  patch: Record<string, unknown> = {},
): Row {
  return {
    id,
    collectionId: "c1",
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
    tests: { assertions: [], captures: [] },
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
        schemaVersion: 3,
        license: { plan: "free", source: "none", available: [], planned: [] },
      };
    case "bootstrap":
      return {
        workspaces: [
          { id: "ws-1", name: "Local Workspace", sortOrder: 0, createdAt: 0, updatedAt: 0 },
        ],
        activeWorkspaceId: "ws-1",
        state: appState,
        databasePath: null,
        schemaVersion: 3,
        storageWarning: null,
        environments,
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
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
    case "get_request":
      return requests.find((r) => r.id === args.id);
    case "update_request":
    case "create_request": {
      saved.push(args);
      const input = args.input as Record<string, unknown>;
      const existing = requests.find((r) => r.id === args.id);
      const row = { ...(existing ?? savedRequest("new", "New", null, 9)), ...input };
      if (existing) Object.assign(existing, input);
      return row;
    }
    case "preview_variables": {
      // Enough of the real thing to tell resolved from unresolved.
      const runtime = (args.runtime as { name: string; value: string }[] | null) ?? [];
      const text = args.text as string;
      const unresolved: string[] = [];
      const resolved = text.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (whole, name: string) => {
        const found = runtime.find((v) => v.name === name);
        if (found) return found.value;
        unresolved.push(name);
        return whole;
      });
      return { text: resolved, unresolved, usedSecrets: [] };
    }
    case "execute_request": {
      sent.push(args);
      const spec = args.spec as { id: string; url: string };
      const key = spec.url.split("/").pop() ?? "";
      const status = statuses[key] ?? 200;
      const body = bodies[key] ?? "{}";

      return {
        requestId: spec.id,
        status,
        statusText: "OK",
        httpVersion: "HTTP/1.1",
        headers: [{ key: "Content-Type", value: "application/json" }],
        body,
        bodyBytes: body.length,
        truncated: false,
        durationMs: 12,
        contentType: "application/json",
        finalUrl: spec.url,
        error: null,
      };
    }
    case "list_environments":
      return environments;
    case "set_collection_environment": {
      const collection = collections.find((c) => c.id === args.id);
      if (!collection) return null;
      collection.environmentId = args.environmentId;
      return collection;
    }
    case "capture_to_environment": {
      captured.push(args);
      const environment = environments.find((e) => e.id === args.environmentId);
      if (!environment) return null;

      // Mirrors the Rust upsert: one row per name, secrets blank in storage.
      const variables = environment.variables as Record<string, unknown>[];
      const stored = args.secret ? "" : args.value;
      const existing = variables.find((v) => v.name === args.name);
      if (existing) {
        existing.value = stored;
        existing.secret = args.secret;
      } else {
        variables.push({
          id: `v${variables.length}`,
          name: args.name,
          value: stored,
          secret: args.secret,
          enabled: true,
          sortOrder: variables.length,
        });
      }
      return environment;
    }
    case "record_history":
    case "list_history":
      return cmd === "list_history" ? [] : null;
    default:
      return null;
  }
}

beforeEach(() => {
  collections = [
    {
      id: "c1",
      workspaceId: "ws-1",
      name: "Test API",
      description: "",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
    },
  ];
  folders = [];
  requests = [savedRequest("login", "Login", null, 0)];
  bodies = {};
  statuses = {};
  sent = [];
  saved = [];
  captured = [];
  appState = {};
  environments = [
    {
      id: "env-1",
      workspaceId: "ws-1",
      name: "Dev",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
      variables: [],
    },
  ];

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    handle(cmd, args ?? {}),
  );

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, plan: "free", loaded: true });
  useRunnerStore.getState().reset();
  useRuntimeStore.getState().clear();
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
  return user;
}

/** Opens the stored request in a tab and switches to the Extract tab. */
async function openExtract(user: ReturnType<typeof userEvent.setup>, id = "login") {
  await useLibraryStore.getState().openRequest(id);
  await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
  await user.click(await screen.findByRole("tab", { name: /^extract/i }));
}

/** Opens the stored request in a tab and switches to the Tests tab. */
async function openTests(user: ReturnType<typeof userEvent.setup>, id = "login") {
  await useLibraryStore.getState().openRequest(id);
  await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
  await user.click(await screen.findByRole("tab", { name: /^tests/i }));
}

const activeTab = () => {
  const state = useAppStore.getState();
  return state.tabs.find((t) => t.id === state.activeTabId)!;
};

/** Picks an environment from the top bar's own dropdown. */
async function pickEnvironment(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(screen.getByRole("combobox", { name: "Active environment" }));
  // Scoped to the list that just opened: a native `<select>` elsewhere on
  // screen contributes options with the same names.
  const list = await screen.findByRole("listbox");
  await user.click(within(list).getByRole("option", { name }));
}

async function send(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^send$/i }));
  await waitFor(() => expect(activeTab().response).not.toBeNull());
}

describe("the environment follows the collection", () => {
  it("selects the collection's environment when one of its requests is opened", async () => {
    collections[0].environmentId = "env-1";
    requests = [savedRequest("login", "Login", null, 0)];

    const user = await boot();
    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();

    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1");
    // And the top bar shows it, rather than needing to be set by hand.
    expect(screen.getByRole("combobox", { name: "Active environment" }).textContent).toContain(
      "Dev",
    );
    void user;
  });

  it("leaves the current selection alone for a collection that has never chosen one", async () => {
    collections[0].environmentId = null;
    requests = [savedRequest("login", "Login", null, 0)];

    await boot();
    useLibraryStore.getState().selectEnvironment("env-1");

    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1");
  });

  it("ignores an environment that has since been deleted", async () => {
    collections[0].environmentId = "env-gone";
    requests = [savedRequest("login", "Login", null, 0)];

    await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    expect(useLibraryStore.getState().activeEnvironmentId).toBeNull();
  });

  it("remembers a environment picked in the top bar against the open collection", async () => {
    requests = [savedRequest("login", "Login", null, 0)];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    await pickEnvironment(user, "Dev");

    await waitFor(() => expect(collections[0].environmentId).toBe("env-1"));
    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1");
  });

  /**
   * The paths that are not "open a request for the first time".
   *
   * Switching between tabs and rebuilding them at launch both change which
   * request is in front without going through `openRequest`, and both left the
   * previous tab's environment selected.
   */
  it("switches environment when the user moves to a tab from another collection", async () => {
    collections.push({
      id: "c2",
      workspaceId: "ws-1",
      name: "Billing",
      description: "",
      sortOrder: 1,
      createdAt: 0,
      updatedAt: 0,
      environmentId: "env-2",
    });
    environments.push({
      id: "env-2",
      workspaceId: "ws-1",
      name: "Billing Dev",
      sortOrder: 1,
      createdAt: 0,
      updatedAt: 0,
      variables: [],
    });
    collections[0].environmentId = "env-1";
    requests = [
      savedRequest("login", "Login", null, 0),
      savedRequest("invoice", "Invoice", null, 0, { collectionId: "c2" }),
    ];

    await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1"));

    await useLibraryStore.getState().openRequest("invoice");
    await waitFor(() => expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-2"));

    // Back to the first tab: the environment has to come back with it.
    const first = useAppStore.getState().tabs[0];
    useAppStore.getState().setActiveTab(first.id);
    await waitFor(() => expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1"));
  });

  it("restores the environment of the tab that reopens at launch", async () => {
    collections[0].environmentId = "env-1";
    requests = [savedRequest("login", "Login", null, 0)];
    appState = {
      openRequestIds: JSON.stringify(["login"]),
      activeRequestId: "login",
    };

    await boot();

    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1");
  });

  it("does not try to remember anything when no saved request is open", async () => {
    const user = await boot();
    await pickEnvironment(user, "Dev");

    expect(useLibraryStore.getState().activeEnvironmentId).toBe("env-1");
    expect(collections[0].environmentId).toBeUndefined();
  });
});

describe("editing assertions", () => {
  it("starts with none, and says the status decides", async () => {
    const user = await boot();
    await openTests(user);

    expect(screen.getByText(/no assertions/i)).toBeTruthy();
    expect(screen.getByText(/status code alone decides/i)).toBeTruthy();
  });

  it("adds an assertion and keeps it on the request", async () => {
    const user = await boot();
    await openTests(user);

    await user.click(screen.getByRole("button", { name: /add assertion/i }));

    const assertions = activeTab().request.tests?.assertions ?? [];
    expect(assertions).toHaveLength(1);
    expect(assertions[0]).toMatchObject({ source: "status", operator: "equals", expected: "200" });
    // Adding one is an edit, so the tab is unsaved.
    expect(activeTab().dirty).toBe(true);
  });

  it("offers only the comparisons that fit the source", async () => {
    const user = await boot();
    await openTests(user);
    await user.click(screen.getByRole("button", { name: /add assertion/i }));

    const source = screen.getByRole("combobox", { name: /^source$/i });
    const comparison = () => screen.getByRole("combobox", { name: /comparison/i });

    // Status has no "contains".
    expect(within(comparison()).queryByText("contains")).toBeNull();

    await user.selectOptions(source, "body");
    expect(within(comparison()).getByText("contains")).toBeTruthy();
  });

  it("shows a field for the path only where one is needed", async () => {
    const user = await boot();
    await openTests(user);
    await user.click(screen.getByRole("button", { name: /add assertion/i }));

    expect(screen.queryByRole("textbox", { name: /header name|^field$/i })).toBeNull();

    await user.selectOptions(screen.getByRole("combobox", { name: /^source$/i }), "json");
    expect(screen.getByRole("textbox", { name: /^field$/i })).toBeTruthy();
  });

  it("removes an assertion", async () => {
    const user = await boot();
    await openTests(user);
    await user.click(screen.getByRole("button", { name: /add assertion/i }));
    await user.click(screen.getByRole("button", { name: /remove assertion/i }));

    expect(activeTab().request.tests?.assertions).toHaveLength(0);
  });

  it("saves assertions with the request", async () => {
    const user = await boot();
    await openTests(user);
    await user.click(screen.getByRole("button", { name: /add assertion/i }));
    await user.click(screen.getByRole("button", { name: /^save$/i }));

    await waitFor(() => expect(saved).toHaveLength(1));
    const input = saved[0].input as { tests: { assertions: unknown[] } };
    expect(input.tests.assertions).toHaveLength(1);
  });
});

describe("running assertions", () => {
  it("reports each one against the response", async () => {
    requests = [
      savedRequest("login", "Login", null, 0, {
        tests: {
          assertions: [
            { id: "a1", enabled: true, source: "status", path: "", operator: "equals", expected: "200" },
            { id: "a2", enabled: true, source: "status", path: "", operator: "equals", expected: "404" },
          ],
          captures: [],
        },
      }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    const response = screen.getByRole("region", { name: /^response$/i });
    await user.click(within(response).getByRole("tab", { name: /tests/i }));

    expect(within(response).getByText("1 passed, 1 failed")).toBeTruthy();
    expect(within(response).getByText("Status code equals 404")).toBeTruthy();
    expect(within(response).getByText("Got 200.")).toBeTruthy();
  });

  it("checks a JSON field from the body", async () => {
    bodies = { login: JSON.stringify({ data: { id: 7 } }) };
    requests = [
      savedRequest("login", "Login", null, 0, {
        tests: {
          assertions: [
            { id: "a1", enabled: true, source: "json", path: "data.id", operator: "equals", expected: "7" },
          ],
          captures: [],
        },
      }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    expect(activeTab().tests.assertions[0].passed).toBe(true);
  });

  it("does not offer a Tests tab on a request that has none", async () => {
    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    const response = screen.getByRole("region", { name: /^response$/i });
    expect(within(response).queryByRole("tab", { name: /tests/i })).toBeNull();
  });
});

describe("captures", () => {
  const withCapture = (secret = false) =>
    savedRequest("login", "Login", null, 0, {
      tests: {
        assertions: [],
        captures: [
          { id: "c1", enabled: true, source: "json", path: "token", variable: "token", secret },
        ],
      },
    });

  it("captures a value and shows what it took", async () => {
    bodies = { login: JSON.stringify({ token: "abc-123" }) };
    requests = [withCapture()];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    expect(useRuntimeStore.getState().variables.token).toMatchObject({ value: "abc-123" });

    const response = screen.getByRole("region", { name: /^response$/i });
    await user.click(within(response).getByRole("tab", { name: /tests/i }));
    expect(within(response).getByText("abc-123")).toBeTruthy();
  });

  it("never shows a captured secret", async () => {
    bodies = { login: JSON.stringify({ token: "super-secret" }) };
    requests = [withCapture(true)];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    const response = screen.getByRole("region", { name: /^response$/i });
    await user.click(within(response).getByRole("tab", { name: /tests/i }));
    expect(within(response).queryByText("super-secret")).toBeNull();
    expect(within(response).getByText(/•+/)).toBeTruthy();
  });

  it("sends a captured value with the next request", async () => {
    bodies = { login: JSON.stringify({ token: "abc-123" }) };
    requests = [
      withCapture(),
      savedRequest("me", "Me", null, 1, { url: "https://api.example.com/me" }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    await useLibraryStore.getState().openRequest("me");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(2));
    await send(user);

    expect(sent).toHaveLength(2);
    // Nothing had been captured when the first one went out.
    expect(sent[0].runtime).toBeNull();
    expect(sent[1].runtime).toEqual([
      expect.objectContaining({ name: "token", value: "abc-123", secret: false }),
    ]);
  });

  it("marks a variable that looks like a credential as secret", async () => {
    const user = await boot();
    await openExtract(user);
    await user.click(screen.getByRole("button", { name: /^add$/i }));

    const name = screen.getByRole("textbox", { name: /^variable$/i });
    await user.type(name, "apiToken");

    expect(activeTab().request.tests?.captures[0]).toMatchObject({
      variable: "apiToken",
      secret: true,
    });
  });

  it("saves the environment the rules write to, not just the rules", async () => {
    // The half of the round trip this side owns. Losing the target on the way
    // to storage is invisible until the next send: the rule still runs, the
    // value still lands in memory, and the environment variable the user chose
    // is never written.
    const user = await boot();
    await openExtract(user);

    await user.selectOptions(screen.getByLabelText(/save to/i), "env-1");
    await user.keyboard("{Control>}s{/Control}");

    await waitFor(() => expect(saved).toHaveLength(1));
    const input = saved[0].input as { tests: { captureTarget: string } };
    expect(input.tests.captureTarget).toBe("env-1");
  });

  it("warns when captures land somewhere requests do not look", async () => {
    // The capture works, the value is stored, and `{{token}}` still comes back
    // unresolved — the one failure in this feature that looks like nothing at
    // all happening.
    const user = await boot();
    await openExtract(user);
    await user.selectOptions(screen.getByLabelText(/save to/i), "env-1");

    expect(screen.getByText(/requests resolve against/i)).toBeTruthy();

    await pickEnvironment(user, "Dev");
    await waitFor(() => expect(screen.queryByText(/requests resolve against/i)).toBeNull());
  });

  it("lists what has been captured, and forgets it on request", async () => {
    bodies = { login: JSON.stringify({ token: "abc-123" }) };
    requests = [withCapture()];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    // The panel lives behind the Environments section of the sidebar.
    await user.click(screen.getByRole("button", { name: /environments/i }));

    expect(await screen.findByText(/captured this session/i)).toBeTruthy();
    expect(screen.getByText("abc-123")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: /forget token/i }));
    expect(useRuntimeStore.getState().variables.token).toBeUndefined();
  });

  it("writes a capture into the chosen environment", async () => {
    bodies = { login: JSON.stringify({ access_token: "ABC123", user: { id: 77 } }) };
    requests = [
      savedRequest("login", "Login", null, 0, {
        tests: {
          assertions: [],
          captures: [
            {
              id: "c1",
              enabled: true,
              source: "json",
              path: "$.access_token",
              variable: "token",
              secret: true,
            },
            {
              id: "c2",
              enabled: true,
              source: "json",
              path: "$.user.id",
              variable: "userId",
              secret: false,
            },
          ],
          captureTarget: "env-1",
        },
      }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    await waitFor(() => expect(captured).toHaveLength(2));
    expect(captured[0]).toMatchObject({
      environmentId: "env-1",
      name: "token",
      value: "ABC123",
      secret: true,
    });
    expect(captured[1]).toMatchObject({
      environmentId: "env-1",
      name: "userId",
      value: "77",
      secret: false,
    });
  });

  it("updates the same variable on a second run instead of duplicating it", async () => {
    bodies = { login: JSON.stringify({ access_token: "FIRST" }) };
    requests = [
      savedRequest("login", "Login", null, 0, {
        tests: {
          assertions: [],
          captures: [
            {
              id: "c1",
              enabled: true,
              source: "json",
              path: "$.access_token",
              variable: "token",
              secret: false,
            },
          ],
          captureTarget: "env-1",
        },
      }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

    await send(user);
    bodies = { login: JSON.stringify({ access_token: "SECOND" }) };
    await send(user);

    await waitFor(() => expect(captured).toHaveLength(2));
    const variables = environments[0].variables as Record<string, unknown>[];
    expect(variables).toHaveLength(1);
    expect(variables[0]).toMatchObject({ name: "token", value: "SECOND" });
  });

  it("leaves the previous value alone when the path is not in the response", async () => {
    bodies = { login: JSON.stringify({ access_token: "KEEP" }) };
    requests = [
      savedRequest("login", "Login", null, 0, {
        tests: {
          assertions: [],
          captures: [
            {
              id: "c1",
              enabled: true,
              source: "json",
              path: "$.access_token",
              variable: "token",
              secret: false,
            },
          ],
          captureTarget: "env-1",
        },
      }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);
    await waitFor(() => expect(captured).toHaveLength(1));

    // A response that simply does not carry the field must not blank it.
    bodies = { login: JSON.stringify({ error: "expired" }) };
    await send(user);

    expect(captured).toHaveLength(1);
    const variables = environments[0].variables as Record<string, unknown>[];
    expect(variables[0]).toMatchObject({ name: "token", value: "KEEP" });
    expect(useRuntimeStore.getState().variables.token.value).toBe("KEEP");
  });

  it("carries a captured token into the next request's Bearer auth", async () => {
    bodies = { login: JSON.stringify({ access_token: "ABC123" }) };
    requests = [
      savedRequest("login", "Login", null, 0, {
        tests: {
          assertions: [],
          captures: [
            {
              id: "c1",
              enabled: true,
              source: "json",
              path: "$.access_token",
              variable: "token",
              secret: true,
            },
          ],
          captureTarget: "env-1",
        },
      }),
      savedRequest("me", "Me", null, 1, {
        auth: {
          type: "bearer",
          username: "",
          password: "",
          token: "{{token}}",
          apiKeyName: "",
          apiKeyValue: "",
          apiKeyLocation: "header",
        },
      }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    await useLibraryStore.getState().openRequest("me");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(2));
    await send(user);

    expect(sent).toHaveLength(2);
    // The template goes over the wire untouched; Rust resolves it, so the
    // token never has to be assembled in the webview.
    expect((sent[1].spec as { auth?: { token?: string } }).auth?.token).toBe("{{token}}");
    // And the captured value travels beside it for that resolution.
    expect(sent[1].runtime).toEqual([
      expect.objectContaining({ name: "token", value: "ABC123", secret: true }),
    ]);
  });

  it("shows a captured variable as resolved, not missing", async () => {
    bodies = { login: JSON.stringify({ token: "abc-123" }) };
    requests = [
      withCapture(),
      savedRequest("me", "Me", null, 1, { url: "https://api.example.com/{{token}}" }),
    ];

    const user = await boot();
    await useLibraryStore.getState().openRequest("login");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));
    await send(user);

    await useLibraryStore.getState().openRequest("me");
    await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(2));

    // Highlighted in the URL as resolved, with the captured value on hover.
    const chip = await screen.findByRole("button", { name: /variable token/i });
    expect(chip.className).toContain("vchip-resolved");
    expect(chip.getAttribute("title")).toContain("abc-123");
    expect(chip.getAttribute("title")).toMatch(/captured/i);
  });
});
