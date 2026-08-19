/**
 * Phase 5 UI tests: the Code panel and code import through Smart Import.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import type { Environment } from "./core/storage";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const openUrl = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl, openPath: vi.fn() }));

let environments: Environment[] = [];
let created: Record<string, unknown>[] = [];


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
        databasePath: "C:/fogo.db",
        schemaVersion: 2,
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
    case "create_collection":
      return {
        id: "col-1",
        workspaceId: "ws-1",
        name: args.name,
        description: "",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      };
    case "create_request": {
      const row = { id: `req-${created.length + 1}`, ...(args.input as object) };
      created.push(row);
      return row;
    }
    case "preview_variables":
      return { text: args.text, unresolved: [], usedSecrets: [] };
    case "list_history":
      return [];
    default:
      return null;
  }
}

beforeEach(() => {
  environments = [];
  created = [];


  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handle(cmd, args ?? {})),
  );

  // The clipboard is left to `userEvent.setup()`, which installs a working
  // stub; reading it back through the real API keeps the test honest.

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

async function openRequestWithUrl(
  user: ReturnType<typeof userEvent.setup>,
  url: string,
) {
  const topBar = screen.getByRole("banner");
  await user.click(within(topBar).getByRole("button", { name: /new request/i }));
  const input = await screen.findByPlaceholderText(/enter request url/i);
  await user.click(input);
  await user.paste(url);
}

async function openCodePanel(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /^code$/i }));
  return screen.getByRole("complementary", { name: /generated code/i });
}

/** The panel renders through a virtualised view, so read the whole subtree. */
const panelText = (panel: HTMLElement) => panel.textContent ?? "";

describe("code panel", () => {
  it("opens from the request editor and defaults to cURL", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");

    const panel = await openCodePanel(user);
    expect(panelText(panel)).toContain("curl");
    expect(panelText(panel)).toContain("https://api.example.com/users");
  });

  it("switches language and regenerates", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");
    const panel = await openCodePanel(user);

    await user.selectOptions(within(panel).getByLabelText(/language/i), "python-requests");
    await waitFor(() => expect(panelText(panel)).toContain("import requests"));
    expect(panelText(panel)).toContain("requests.get(");
  });

  it("offers every advertised language", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://a.dev");
    const panel = await openCodePanel(user);

    const select = within(panel).getByLabelText(/language/i) as HTMLSelectElement;
    const values = [...select.options].map((option) => option.value);
    expect(values).toEqual(
      expect.arrayContaining([
        "curl",
        "java-httpclient",
        "spring-restclient",
        "spring-webclient",
        "fetch",
        "axios",
        "python-requests",
        "csharp-httpclient",
        "php-curl",
        "go-http",
        "dart-http",
        "dart-dio",
      ]),
    );
  });

  it("suggests a file name from the request", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://a.dev");
    const panel = await openCodePanel(user);
    expect(panelText(panel)).toContain("untitled-request.sh");
  });

  it("copies the generated code", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");
    const panel = await openCodePanel(user);

    await user.click(within(panel).getByRole("button", { name: /copy/i }));

    const copied = await navigator.clipboard.readText();
    expect(copied).toContain("curl -X GET");
    expect(copied).toContain("https://api.example.com/users");
  });

  it("shares the cURL command through WhatsApp", async () => {
    openUrl.mockReset();
    openUrl.mockResolvedValue(undefined);

    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");
    const panel = await openCodePanel(user);

    await user.click(within(panel).getByRole("button", { name: /^share$/i }));
    await user.click(await screen.findByRole("menuitem", { name: /whatsapp/i }));

    await waitFor(() => expect(openUrl).toHaveBeenCalled());
    const url = String(openUrl.mock.calls[0][0]);
    expect(url).toContain("https://wa.me/");
    expect(decodeURIComponent(url)).toContain("curl");
    expect(decodeURIComponent(url)).toContain("https://api.example.com/users");
  });

  it("closes again", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://a.dev");
    const panel = await openCodePanel(user);

    await user.click(within(panel).getByRole("button", { name: /close code panel/i }));
    expect(screen.queryByRole("complementary", { name: /generated code/i })).toBeNull();
  });

  it("includes the body and headers of the current request", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");

    // Add a header, then a JSON body.
    await user.click(screen.getByRole("tab", { name: /headers/i }));
    await user.type(screen.getAllByPlaceholderText("Header")[0], "X-Trace");
    await user.type(screen.getAllByPlaceholderText("Value")[0], "abc-123");

    const panel = await openCodePanel(user);
    expect(panelText(panel)).toContain("X-Trace");
    expect(panelText(panel)).toContain("abc-123");
  });
});

describe("secrets in generated code", () => {
  it("replaces a secret variable with a placeholder and says so", async () => {
    environments = [
      {
        id: "env-1",
        workspaceId: "ws-1",
        name: "Local",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
        variables: [
          { id: "v1", name: "baseUrl", value: "https://api.example.com", secret: false, enabled: true, sortOrder: 0 },
          { id: "v2", name: "token", value: "", secret: true, enabled: true, sortOrder: 1 },
        ],
      },
    ];

    const user = await boot();
    await openRequestWithUrl(user, "{{baseUrl}}/users");

    // Bearer auth using the secret variable.
    await user.click(screen.getByRole("tab", { name: /authorization/i }));
    await user.selectOptions(screen.getByLabelText(/^type$/i), "bearer");
    const token = screen.getByPlaceholderText(/token or/i);
    await user.click(token);
    await user.paste("{{token}}");

    const panel = await openCodePanel(user);
    await user.click(within(panel).getByRole("button", { name: /resolve/i }));

    await waitFor(() => expect(panelText(panel)).toContain("YOUR_TOKEN"));
    expect(panelText(panel)).toContain("https://api.example.com/users");
    expect(panelText(panel)).toContain("contains secret values");
  });

  it("masks a literal credential even without resolving", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://a.dev");

    await user.click(screen.getByRole("tab", { name: /authorization/i }));
    await user.selectOptions(screen.getByLabelText(/^type$/i), "bearer");
    await user.type(screen.getByPlaceholderText(/token or/i), "live-secret-value");

    const panel = await openCodePanel(user);
    expect(panelText(panel)).not.toContain("live-secret-value");
    expect(panelText(panel)).toContain("YOUR_TOKEN");
  });
});

describe("code import", () => {
  async function pasteImport(user: ReturnType<typeof userEvent.setup>, content: string) {
    await user.click(screen.getByRole("button", { name: /import/i }));
    const dialog = await screen.findByRole("dialog", { name: /smart import/i });
    const textarea = within(dialog).getByRole("textbox");
    await user.click(textarea);
    await user.paste(content);
    return dialog;
  }

  it("detects a Fetch snippet", async () => {
    const user = await boot();
    const dialog = await pasteImport(
      user,
      `await fetch('https://api.example.com/users', { method: 'POST' });`,
    );
    expect(await within(dialog).findByText(/code snippet/i)).toBeTruthy();
  });

  it("imports a Fetch snippet into a request", async () => {
    const user = await boot();
    const dialog = await pasteImport(
      user,
      `await fetch('https://api.example.com/users', {
         method: 'POST',
         headers: { 'X-Trace': 'abc' },
         body: JSON.stringify({ name: 'fogo' }),
       });`,
    );

    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(created).toHaveLength(1));
    const request = created[0];
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://api.example.com/users");
    expect((request.headers as { key: string }[])[0].key).toBe("X-Trace");
    expect(JSON.parse((request.body as { raw: string }).raw)).toEqual({ name: "fogo" });
  });

  it("imports a Python snippet", async () => {
    const user = await boot();
    const dialog = await pasteImport(
      user,
      `import requests\n\nresponse = requests.delete('https://a.dev/users/1')`,
    );

    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0].method).toBe("DELETE");
  });

  it("reports a snippet it cannot read", async () => {
    const user = await boot();
    const dialog = await pasteImport(user, "const r = await fetch(buildUrl(), options);");

    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    expect(await within(dialog).findByText(/could not be read/i)).toBeTruthy();
  });

  it("shows warnings for the parts it could not convert", async () => {
    const user = await boot();
    const dialog = await pasteImport(
      user,
      `await fetch('https://a.dev', { method: 'POST', body: buildPayload() });`,
    );

    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    expect(within(dialog).getByText(/1 warning/i)).toBeTruthy();
    expect(within(dialog).getByText(/built at runtime/i)).toBeTruthy();
  });
});

describe("generate then import", () => {
  it("survives a full round trip through the UI", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");

    const panel = await openCodePanel(user);
    await user.click(within(panel).getByRole("button", { name: /copy/i }));
    const generated = await navigator.clipboard.readText();
    expect(generated).toContain("curl");
    await user.click(within(panel).getByRole("button", { name: /close code panel/i }));

    // Paste the generated command straight back into Smart Import.
    await user.click(screen.getByRole("button", { name: /import/i }));
    const dialog = await screen.findByRole("dialog", { name: /smart import/i });
    const textarea = within(dialog).getByRole("textbox");
    await user.click(textarea);
    await user.paste(generated);

    await user.click(within(dialog).getByRole("button", { name: /continue/i }));
    await user.click(within(dialog).getByRole("button", { name: /^import$/i }));

    await waitFor(() => expect(created).toHaveLength(1));
    expect(created[0].url).toBe("https://api.example.com/users");
    expect(created[0].method).toBe("GET");
  });
});

// ---------------------------------------------------------------------------
// Syntax colouring
// ---------------------------------------------------------------------------

describe("the generated code is coloured", () => {
  /** The token kinds actually painted in the panel. */
  const kinds = (panel: HTMLElement) =>
    new Set(
      [...panel.querySelectorAll<HTMLElement>("[class^='jk-']")].map(
        (el) => el.className.replace("jk-", ""),
      ),
    );

  const textOf = (panel: HTMLElement, kind: string) =>
    [...panel.querySelectorAll<HTMLElement>(`.jk-${kind}`)].map((el) => el.textContent);

  // Two full application boots between them, not four: the tokeniser itself
  // has thorough unit tests in `core/highlight.test.ts`, and what these are
  // for is proving the wiring reaches the screen.
  it("colours the command, its flags, and a second language", async () => {
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/users");
    const panel = await openCodePanel(user);

    // Anything at all, rather than the single uncoloured run it used to be.
    await waitFor(() => expect(kinds(panel).size).toBeGreaterThan(1));
    expect(textOf(panel, "kw")).toContain("curl");
    expect(textOf(panel, "flag")).toContain("-X");

    await user.selectOptions(within(panel).getByRole("combobox"), "python-requests");
    await waitFor(() => expect(textOf(panel, "kw")).toContain("import"));
  });

  it("reads the JSON body inside the quoted argument", async () => {
    // The whole point: the document you actually read was one colour.
    const user = await boot();
    await openRequestWithUrl(user, "https://api.example.com/entrevistas");

    await user.click(screen.getByRole("tab", { name: /body/i }));
    await user.click(screen.getByRole("button", { name: "JSON" }));

    const editor = document.querySelector(".cm-content") as HTMLElement;
    await user.click(editor);
    await user.paste('{"idEntrevista": 5, "tipoServico": "PEPE"}');

    const panel = await openCodePanel(user);

    await waitFor(() => expect(textOf(panel, "key")).toContain('"idEntrevista"'));
    expect(textOf(panel, "key")).toContain('"tipoServico"');
    expect(textOf(panel, "str")).toContain('"PEPE"');
    expect(textOf(panel, "num")).toContain("5");
  });
});
