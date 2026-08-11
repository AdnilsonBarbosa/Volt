/**
 * How the response pane reacts to what came back.
 *
 * pdf.js is mocked: it needs a worker and a canvas, neither of which jsdom
 * has. What is tested here is everything around it — which viewer opens, what
 * the tabs say, that the bytes are fetched once, and that a failed render
 * never costs the user the file.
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

const saveDialog = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", () => ({ save: saveDialog, open: vi.fn() }));

const openPath = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-opener", () => ({ openPath }));

/**
 * A stand-in for pdf.js.
 *
 * The real one starts a worker and paints a canvas. Neither exists in jsdom,
 * and neither is what these tests are about.
 */
const pdfState = vi.hoisted(() => ({ pages: 3, shouldFail: false }));
vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: () => ({
    promise: pdfState.shouldFail
      ? Promise.reject(new Error("Invalid PDF structure."))
      : Promise.resolve({
          numPages: pdfState.pages,
          cleanup: () => Promise.resolve(),
          getPage: () =>
            Promise.resolve({
              getViewport: ({ scale }: { scale: number }) => ({
                width: 600 * scale,
                height: 850 * scale,
              }),
              render: () => ({ promise: Promise.resolve(), cancel: () => {} }),
            }),
        }),
    destroy: () => Promise.resolve(),
  }),
}));

interface Row {
  id: string;
  [key: string]: unknown;
}

let response: Record<string, unknown> = {};
let bytesBase64 = "";
let bytesRequests = 0;
let savedTo: { requestId: string; path: string } | null = null;

const requests: Row[] = [
  {
    id: "r1",
    collectionId: "c1",
    folderId: null,
    name: "Report",
    method: "GET",
    url: "https://api.example.com/reports/summary",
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
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
  },
];

function result(patch: Record<string, unknown>) {
  return {
    requestId: "r1",
    status: 200,
    statusText: "OK",
    httpVersion: "HTTP/2.0",
    headers: [{ key: "Content-Type", value: "application/pdf" }],
    body: "",
    bodyBytes: 284_000,
    truncated: false,
    durationMs: 420,
    contentType: "application/pdf",
    finalUrl: "https://api.example.com/reports/summary",
    error: null,
    bodyKind: "pdf",
    filename: null,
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
        state: {},
        databasePath: null,
        schemaVersion: 3,
        storageWarning: null,
        environments: [],
        activeEnvironmentId: null,
        secretStore: "Windows Credential Manager",
        secretStoreDegraded: false,
      };
    case "load_workspace_tree":
      return {
        collections: [
          {
            id: "c1",
            workspaceId: "ws-1",
            name: "API",
            description: "",
            sortOrder: 0,
            createdAt: 0,
            updatedAt: 0,
          },
        ],
        folders: [],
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
    case "execute_request":
      return response;
    case "response_bytes":
      bytesRequests += 1;
      if (bytesBase64 === "") throw new Error("gone");
      return bytesBase64;
    case "save_response":
      savedTo = { requestId: args.requestId as string, path: args.path as string };
      return 284_000;
    case "list_history":
      return [];
    default:
      return null;
  }
}

beforeEach(() => {
  response = result({});
  // "%PDF-1.4" — enough for the mock; the real bytes never reach the frontend
  // as text, which is the point of the Rust-side tests.
  bytesBase64 = "JVBERi0xLjQK";
  bytesRequests = 0;
  savedTo = null;

  invoke.mockReset();
  invoke.mockImplementation((cmd: string, args: Record<string, unknown>) =>
    handle(cmd, args ?? {}),
  );
  saveDialog.mockReset();
  saveDialog.mockResolvedValue("C:/Users/x/Downloads/summary.pdf");
  openPath.mockReset();
  openPath.mockResolvedValue(undefined);

  pdfState.pages = 3;
  pdfState.shouldFail = false;

  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  (globalThis as unknown as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as unknown as Record<string, unknown>).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  URL.createObjectURL = vi.fn(() => "blob:mock");
  URL.revokeObjectURL = vi.fn();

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

async function sendAndSee() {
  render(<App />);
  const user = userEvent.setup();
  await waitFor(() => expect(useLibraryStore.getState().ready).toBe(true));

  await useLibraryStore.getState().openRequest("r1");
  await waitFor(() => expect(useAppStore.getState().tabs).toHaveLength(1));

  await user.click(screen.getByRole("button", { name: /^send$/i }));
  await waitFor(() =>
    expect(screen.getByRole("region", { name: /^response$/i })).toBeTruthy(),
  );
  return user;
}

const responsePane = () => screen.getByRole("region", { name: /^response$/i });

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

describe("a PDF response", () => {
  it("offers Preview and Headers rather than a body", async () => {
    await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByRole("tab", { name: /preview/i })).toBeTruthy());
    expect(within(pane).getByRole("tab", { name: /headers/i })).toBeTruthy();
    expect(within(pane).queryByRole("tab", { name: /^body/i })).toBeNull();
  });

  it("never shows the raw bytes", async () => {
    await sendAndSee();
    // The text field is empty for a binary body; nothing can print `%PDF`.
    expect(responsePane().textContent).not.toContain("%PDF");
  });

  it("keeps the status line exactly as it was", async () => {
    await sendAndSee();
    const pane = responsePane();

    expect(within(pane).getByText("200 OK")).toBeTruthy();
    expect(within(pane).getByText("420 ms")).toBeTruthy();
    expect(within(pane).getByText("HTTP/2.0")).toBeTruthy();

    // The size shows twice — status line and tab badge — so this looks at the
    // status line specifically.
    const status = within(pane).getByRole("status");
    expect(within(status).getByText(/277(\.\d+)? KB/)).toBeTruthy();
  });

  it("renders the pages with navigation and zoom", async () => {
    await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByText("1 / 3")).toBeTruthy());
    expect(within(pane).getByRole("button", { name: /next page/i })).toBeTruthy();
    expect(within(pane).getByRole("button", { name: /zoom in/i })).toBeTruthy();
    expect(within(pane).getByRole("button", { name: /zoom out/i })).toBeTruthy();
    expect(within(pane).getByTitle(/fit to width/i)).toBeTruthy();
  });

  it("opens at 125%, not fitted", async () => {
    await sendAndSee();
    const pane = responsePane();

    // A fitted A4 page in a half-height pane is too small to read, so the
    // first thing a user would do is zoom. This does it for them.
    await waitFor(() => expect(within(pane).getByText("125%")).toBeTruthy());
  });

  it("toggles between fit and 125% from the zoom label", async () => {
    const user = await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByText("125%")).toBeTruthy());

    await user.click(within(pane).getByText("125%"));
    expect(within(pane).getByText("Fit")).toBeTruthy();

    await user.click(within(pane).getByText("Fit"));
    expect(within(pane).getByText("125%")).toBeTruthy();
  });

  it("fetches the bytes once, not per render", async () => {
    await sendAndSee();
    await waitFor(() => expect(bytesRequests).toBeGreaterThan(0));
    expect(bytesRequests).toBe(1);
  });

  it("still shows the headers", async () => {
    await sendAndSee();
    const pane = responsePane();
    const user = userEvent.setup();

    await user.click(within(pane).getByRole("tab", { name: /headers/i }));
    expect(within(pane).getByText("Content-Type")).toBeTruthy();
    expect(within(pane).getByText("application/pdf")).toBeTruthy();
  });

  it("saves through Rust, so the bytes are the server's own", async () => {
    const user = await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByRole("button", { name: /save as/i })).toBeTruthy());
    await user.click(within(pane).getByRole("button", { name: /save as/i }));

    await waitFor(() => expect(savedTo).not.toBeNull());
    expect(savedTo?.requestId).toBe("r1");
    // The suggested name comes from the URL when the server sent none.
    expect(saveDialog).toHaveBeenCalledWith({ defaultPath: "summary.pdf" });
  });

  it("uses the name from Content-Disposition when there is one", async () => {
    response = result({ filename: "certificado.pdf" });
    const user = await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByRole("button", { name: /save as/i })).toBeTruthy());
    await user.click(within(pane).getByRole("button", { name: /save as/i }));

    await waitFor(() =>
      expect(saveDialog).toHaveBeenCalledWith({ defaultPath: "certificado.pdf" }),
    );
  });

  it("opens externally by saving first, then handing the path to the system", async () => {
    const user = await sendAndSee();
    const pane = responsePane();

    await waitFor(() =>
      expect(within(pane).getByRole("button", { name: /open external/i })).toBeTruthy(),
    );
    await user.click(within(pane).getByRole("button", { name: /open external/i }));

    await waitFor(() => expect(openPath).toHaveBeenCalledWith("C:/Users/x/Downloads/summary.pdf"));
  });

  it("does not lose the response when the viewer cannot render it", async () => {
    pdfState.shouldFail = true;
    await sendAndSee();
    const pane = responsePane();

    await waitFor(() =>
      expect(within(pane).getByText(/unable to preview this pdf/i)).toBeTruthy(),
    );
    // The file is still there to keep.
    expect(within(pane).getByRole("button", { name: /save as/i })).toBeTruthy();
    expect(within(pane).getByRole("button", { name: /open external/i })).toBeTruthy();
  });

  it("says so plainly when the bytes are no longer held", async () => {
    bytesBase64 = "";
    await sendAndSee();

    await waitFor(() =>
      expect(within(responsePane()).getByText(/no longer held/i)).toBeTruthy(),
    );
  });

  it("expands to the whole area and comes back on Escape", async () => {
    const user = await sendAndSee();
    const pane = responsePane();

    await waitFor(() =>
      expect(within(pane).getByRole("button", { name: /expand preview/i })).toBeTruthy(),
    );
    await user.click(within(pane).getByRole("button", { name: /expand preview/i }));

    // The request editor is gone while expanded.
    await waitFor(() => expect(screen.queryByPlaceholderText(/enter request url/i)).toBeNull());

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.getByPlaceholderText(/enter request url/i)).toBeTruthy());
  });
});

// ---------------------------------------------------------------------------
// Images and other files
// ---------------------------------------------------------------------------

describe("an image response", () => {
  beforeEach(() => {
    response = result({
      bodyKind: "image",
      contentType: "image/png",
      headers: [{ key: "Content-Type", value: "image/png" }],
      bodyBytes: 12_400,
      finalUrl: "https://api.example.com/files/avatar.png",
    });
    bytesBase64 = "iVBORw0KGgo=";
  });

  it("shows the image with fit and zoom", async () => {
    await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByRole("img")).toBeTruthy());
    expect(within(pane).getByRole("tab", { name: /preview/i })).toBeTruthy();
    expect(within(pane).getByRole("button", { name: /zoom in/i })).toBeTruthy();
    expect(within(pane).getByTitle(/fit to the pane/i)).toBeTruthy();
  });

  it("can still be saved", async () => {
    const user = await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByRole("button", { name: /save as/i })).toBeTruthy());
    await user.click(within(pane).getByRole("button", { name: /save as/i }));

    await waitFor(() => expect(savedTo?.requestId).toBe("r1"));
  });
});

describe("a file with no viewer", () => {
  beforeEach(() => {
    response = result({
      bodyKind: "binary",
      contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      headers: [{ key: "Content-Type", value: "application/vnd.ms-excel" }],
      bodyBytes: 45_000,
      filename: "relatorio.xlsx",
    });
    bytesBase64 = "UEsDBA==";
  });

  it("names it and says what it is, without pretending to render it", async () => {
    await sendAndSee();
    const pane = responsePane();

    await waitFor(() => expect(within(pane).getByText("relatorio.xlsx")).toBeTruthy());
    expect(within(pane).getByText(/excel spreadsheet/i)).toBeTruthy();
    expect(within(pane).getByRole("tab", { name: /file/i })).toBeTruthy();
    expect(within(pane).queryByRole("img")).toBeNull();
  });
});

describe("a JSON response", () => {
  beforeEach(() => {
    response = result({
      bodyKind: "text",
      contentType: "application/json",
      headers: [{ key: "Content-Type", value: "application/json" }],
      body: '{"ok":true}',
      bodyBytes: 11,
    });
  });

  it("is unaffected: still Body, Pretty and Raw", async () => {
    await sendAndSee();
    const pane = responsePane();

    expect(within(pane).getByRole("tab", { name: /^body/i })).toBeTruthy();
    expect(within(pane).getByText("Pretty")).toBeTruthy();
    expect(within(pane).getByText("Raw")).toBeTruthy();
    // No bytes are fetched for text.
    expect(bytesRequests).toBe(0);
  });
});
