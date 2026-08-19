/**
 * The Settings dialog, driven the way a user drives it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import App from "./App";
import { useAppStore } from "./store/appStore";
import { useLibraryStore } from "./store/libraryStore";
import { useDialogStore } from "./store/dialogStore";
import { DEFAULT_SETTINGS, useSettingsStore } from "./store/settingsStore";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let appState: Record<string, string> = {};
let clearedHistory = false;

function handle(cmd: string, args: Record<string, unknown>): unknown {
  switch (cmd) {
    case "app_info":
      return {
        version: "0.1.0",
        channel: "stable",
        build: "1770000000",
        logFile: "C:/Users/x/AppData/Local/Fogo/logs/fogo.log",
        databaseFile: "C:/Users/x/AppData/Local/Fogo/fogo.db",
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
        state: appState,
        databasePath: "C:/Users/x/AppData/Local/Fogo/fogo.db",
        schemaVersion: 2,
        storageWarning: null,
        environments: [],
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "load_workspace_tree":
      return { collections: [], folders: [], requests: [] };
    case "list_environments":
      return [];
    case "list_history":
      return [];
    case "clear_history":
      clearedHistory = true;
      return 0;
    case "set_app_state":
      appState[args.key as string] = args.value as string;
      return null;
    default:
      return null;
  }
}

beforeEach(() => {
  appState = {};
  clearedHistory = false;

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    Promise.resolve(handle(cmd, args ?? {})),
  );

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  document.documentElement.removeAttribute("data-theme");
  document.documentElement.removeAttribute("style");

  useAppStore.setState({ tabs: [], activeTabId: null, sidebarCollapsed: false, sidebarWidth: 240 });
  useSettingsStore.setState({ ...DEFAULT_SETTINGS, plan: "free", loaded: false });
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

async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: /settings/i }));
  return screen.findByRole("dialog", { name: /settings/i });
}

describe("opening settings", () => {
  it("opens from the top bar", async () => {
    const user = await boot();
    const dialog = await openSettings(user);
    expect(within(dialog).getByRole("heading", { name: "General" })).toBeTruthy();
  });

  it("opens with Ctrl+,", async () => {
    const user = await boot();
    await user.keyboard("{Control>},{/Control}");
    expect(await screen.findByRole("dialog", { name: /settings/i })).toBeTruthy();
  });

  it("offers every section the roadmap listed", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    for (const name of [
      "General",
      "Appearance",
      "Network",
      "Editor",
      "Privacy",
      "Data",
      "Updates",
      "About",
    ]) {
      expect(within(dialog).getByRole("button", { name }), name).toBeTruthy();
    }
  });
});

describe("appearance", () => {
  it("switches the app to the light theme", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Appearance" }));
    await user.click(within(dialog).getByRole("button", { name: /^light$/i }));

    // The stylesheet keys off this attribute; without it the light palette
    // that ships in tokens.css is unreachable.
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(useSettingsStore.getState().theme).toBe("light");
  });

  it("goes back to dark", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Appearance" }));
    await user.click(within(dialog).getByRole("button", { name: /^light$/i }));
    await user.click(within(dialog).getByRole("button", { name: /^dark$/i }));

    expect(document.documentElement.dataset.theme).toBe("dark");
  });

  it("changes the interface size", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Appearance" }));

    // jsdom does not implement dragging or arrow keys on a range input, so the
    // change event is dispatched directly.
    const slider = within(dialog).getByLabelText(/interface size/i);
    fireEvent.change(slider, { target: { value: "16" } });

    expect(useSettingsStore.getState().fontSize).toBe(16);
    expect(document.documentElement.style.getPropertyValue("--text-md")).toBe("16px");
    expect(DEFAULT_SETTINGS.fontSize).not.toBe(16);
  });

  it("persists the choice", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Appearance" }));
    await user.click(within(dialog).getByRole("button", { name: /^light$/i }));

    await waitFor(() => expect(appState.settings).toBeTruthy());
    expect(JSON.parse(appState.settings).theme).toBe("light");
  });
});

describe("network defaults", () => {
  it("changes the timeout used by new requests", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Network" }));
    const input = within(dialog).getByLabelText(/request timeout/i);
    await user.clear(input);
    await user.type(input, "12");
    // The value settles on Enter, so a momentary empty box is not clamped to
    // the minimum and left sitting in front of what is typed next.
    await user.keyboard("{Enter}");

    expect(useSettingsStore.getState().defaultTimeoutMs).toBe(12000);

    // A request opened afterwards must actually use it.
    useAppStore.getState().newTab();
    expect(useAppStore.getState().tabs[0].request.timeoutMs).toBe(12000);
  });

  it("clamps a value typed outside the allowed range", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Network" }));
    const input = within(dialog).getByLabelText(/request timeout/i);
    await user.clear(input);
    await user.type(input, "99999");
    await user.keyboard("{Enter}");

    expect(useSettingsStore.getState().defaultTimeoutMs).toBe(600000);
  });

  it("changes whether new requests follow redirects", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Network" }));
    // Named rather than positional: the Network section has several
    // checkboxes now, and an index would silently start toggling the wrong one.
    await user.click(within(dialog).getByRole("checkbox", { name: "Follow redirects" }));

    expect(useSettingsStore.getState().followRedirects).toBe(false);
    useAppStore.getState().newTab();
    expect(useAppStore.getState().tabs[0].request.followRedirects).toBe(false);
  });
});

describe("privacy", () => {
  it("stops recording history when turned off", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Privacy" }));
    await user.click(within(dialog).getAllByRole("checkbox")[0]);

    expect(useSettingsStore.getState().recordHistory).toBe(false);

    // The store must honour it rather than the UI merely hiding the panel.
    await useLibraryStore.getState().recordExecution({
      workspaceId: "ws-1",
      method: "GET",
      url: "https://a.dev",
      status: 200,
      durationMs: 1,
      responseSize: 0,
      errorKind: null,
      snapshot: {
        method: "GET",
        url: "https://a.dev",
        params: [],
        headers: [],
        body: { type: "none", raw: "", form: [] },
        settings: { timeoutMs: 30000, followRedirects: true },
        redacted: false,
      },
    });

    expect(invoke.mock.calls.some((call) => call[0] === "record_history")).toBe(false);
  });

  it("states plainly that nothing is sent anywhere", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Privacy" }));
    expect(within(dialog).getByText(/no telemetry/i)).toBeTruthy();
  });
});

describe("data", () => {
  it("shows where everything is kept", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Data" }));

    expect(await within(dialog).findByText(/fogo\.db/)).toBeTruthy();
    expect(within(dialog).getByText(/fogo\.log/)).toBeTruthy();
    expect(within(dialog).getByText(/Windows Credential Manager/)).toBeTruthy();
  });

  it("clears history after a confirmation", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "Data" }));
    await user.click(within(dialog).getByRole("button", { name: /^clear$/i }));

    const confirm = await screen.findByRole("dialog", { name: /clear history/i });
    await user.click(within(confirm).getByRole("button", { name: /clear history/i }));

    await waitFor(() => expect(clearedHistory).toBe(true));
  });
});

describe("about", () => {
  it("reports the version, build and channel", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "About" }));

    expect(await within(dialog).findByText("0.1.0")).toBeTruthy();
    expect(within(dialog).getByText("1770000000")).toBeTruthy();
    expect(within(dialog).getByText("stable")).toBeTruthy();
    expect(within(dialog).getByText("v2")).toBeTruthy();
  });

  it("lists what is available and what is not built", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "About" }));

    expect(within(dialog).getByText(/send requests/i)).toBeTruthy();
    expect(within(dialog).getByText("AI assistant")).toBeTruthy();
    expect(within(dialog).getAllByText(/not built/i).length).toBeGreaterThan(0);
  });

  /**
   * This screen is the only place a user finds out what Fogo can do. Seven
   * features shipped without it saying a word, so what it names is checked.
   */
  it("names the features built since the first beta", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "About" }));

    for (const feature of [
      /graphql/i,
      /digest and oauth/i,
      /proxy, client certificates/i,
      /global and collection variables/i,
      /collections stored as files/i,
      /git: status, commit/i,
      /data-driven runs/i,
    ]) {
      expect(within(dialog).getByText(feature), String(feature)).toBeTruthy();
    }
  });

  it("groups them, rather than showing one wall of twenty-two", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "About" }));

    expect(within(dialog).getByText("Requests and authorization")).toBeTruthy();
    expect(within(dialog).getByText("Collections and variables")).toBeTruthy();
    expect(within(dialog).getByText("Running and testing")).toBeTruthy();
    // Everything unbuilt sits under one heading, at the end.
    expect(within(dialog).getByText("Planned")).toBeTruthy();
  });

  it("says plainly that nothing is withheld", async () => {
    const user = await boot();
    const dialog = await openSettings(user);

    await user.click(within(dialog).getByRole("button", { name: "About" }));
    expect(within(dialog).getByText(/nothing is\s+withheld/i)).toBeTruthy();
  });
});
