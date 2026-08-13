import { create } from "zustand";
import * as api from "../core/storage";
import type { Collection, Folder, HistoryEntry, SavedRequest, WorkspaceTree } from "../core/storage";
import type { AuthConfig } from "../core/types";
import { describeFailure } from "../core/storage";
import { notify } from "../core/notify";
import { chooseFolder } from "../core/files";
import { buildTree, filterTree, sortChildren, type CollectionNode } from "../core/tree";
import {
  useAppStore,
  newTabState,
  emptyRequest,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
} from "./appStore";
import { useSettingsStore } from "./settingsStore";
import { fromSavedRequest } from "../core/storage";

const STATE_KEYS = {
  workspace: "activeWorkspaceId",
  environment: "activeEnvironmentId",
  sidebarWidth: "sidebarWidth",
  sidebarCollapsed: "sidebarCollapsed",
  openRequests: "openRequestIds",
  activeRequest: "activeRequestId",
  expanded: "expandedNodes",
  settings: "settings",
} as const;

/**
 * Which part of a collection's settings is open.
 *
 * Carried so a menu entry can land on the right one. Git lived under a menu
 * item called "Authorization…", below the auth form, where nobody looking for
 * it would ever have found it.
 */
export type CollectionSection = "auth" | "variables" | "git";

/** Shown in place of a secret's value; never sent back as a real value. */
export const SECRET_MASK = "••••••••••";

const EMPTY_TREE: WorkspaceTree = { collections: [], folders: [], requests: [] };

export const HISTORY_PAGE_SIZE = 50;

interface LibraryState {
  ready: boolean;
  storageWarning: string | null;
  databasePath: string | null;

  workspaces: api.Workspace[];
  activeWorkspaceId: string | null;

  environments: api.Environment[];
  activeEnvironmentId: string | null;
  /**
   * The environment whose editor is open in the main area.
   *
   * Separate from `activeEnvironmentId`: editing one does not make it the one
   * requests resolve against, and switching the active environment does not
   * change what is on screen.
   */
  editingEnvironmentId: string | null;
  /**
   * The collection whose settings are open in the main area.
   *
   * Same arrangement as the environment editor: a collection's authorization is
   * a form, and the sidebar is the wrong width for one.
   */
  editingCollectionId: string | null;
  /** Which part of the collection's settings to open on. */
  collectionSection: CollectionSection;
  /**
   * The layers under the selected environment.
   *
   * Held here so every highlighted `{{variable}}` agrees about what resolves,
   * and so a value defined on a collection is not reported as missing.
   */
  globals: api.Environment | null;
  /** A collection's own variables, by collection id, loaded when needed. */
  collectionVariables: Record<string, api.Environment>;
  loadVariableLayers: (collectionId?: string | null) => Promise<void>;
  /**
   * Whether the git screen is showing.
   *
   * Not per collection: git works on the one folder every collection is
   * written into, so it belongs to the workspace and not to any collection.
   */
  gitOpen: boolean;
  secretStore: string;
  secretStoreDegraded: boolean;

  tree: WorkspaceTree;
  expanded: Record<string, boolean>;
  selectedNodeId: string | null;
  treeQuery: string;

  history: HistoryEntry[];
  historyLoading: boolean;
  historyExhausted: boolean;
  historySearch: string;
  historyMethod: string;

  init: () => Promise<void>;
  refreshTree: () => Promise<void>;
  refreshEnvironments: () => Promise<void>;

  selectWorkspace: (id: string) => Promise<void>;
  createWorkspace: (name: string) => Promise<void>;
  renameWorkspace: (id: string, name: string) => Promise<void>;
  deleteWorkspace: (id: string) => Promise<void>;

  selectEnvironment: (id: string | null) => void;
  /**
   * Picks an environment and remembers it on the open request's collection, so
   * the rest of that collection opens against the same one.
   */
  chooseEnvironment: (id: string | null) => Promise<void>;
  /** Selects whatever environment a collection works against, if it has one. */
  applyCollectionEnvironment: (collectionId: string) => void;
  /** Opens the full editor in the main area; null while none is open. */
  openEnvironmentEditor: (id: string) => void;
  closeEnvironmentEditor: () => void;
  createEnvironment: (name: string) => Promise<api.Environment | null>;
  renameEnvironment: (id: string, name: string) => Promise<void>;
  deleteEnvironment: (id: string) => Promise<void>;
  duplicateEnvironment: (id: string) => Promise<void>;
  saveEnvironmentVariables: (
    id: string,
    variables: api.EnvironmentVariable[],
  ) => Promise<boolean>;

  createCollection: (name: string) => Promise<Collection | null>;
  renameCollection: (id: string, name: string) => Promise<void>;
  deleteCollection: (id: string) => Promise<void>;
  duplicateCollection: (id: string) => Promise<void>;
  /**
   * Writes a collection out as a folder of files, for a repository.
   *
   * Uses the folder the collection is linked to; `choose` forces the picker,
   * for moving it somewhere else.
   */
  exportCollectionToFolder: (id: string, choose?: boolean) => Promise<void>;
  /** Reads a collection folder back in, as a new collection. */
  importCollectionFromFolder: () => Promise<void>;
  /** Opens the collection's settings in the main area; null while none is open. */
  openCollectionSettings: (id: string, section?: CollectionSection) => void;
  openGit: () => void;
  closeGit: () => void;
  closeCollectionSettings: () => void;
  /** Replaces the authorization the collection's requests inherit. */
  saveCollectionAuth: (id: string, auth: AuthConfig) => Promise<boolean>;

  createFolder: (collectionId: string, parentFolderId: string | null, name: string) => Promise<void>;
  renameFolder: (id: string, name: string) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  duplicateFolder: (id: string) => Promise<void>;
  moveFolder: (id: string, collectionId: string, parentFolderId: string | null) => Promise<void>;

  saveNewRequest: (
    tabId: string,
    collectionId: string,
    folderId: string | null,
    name: string,
  ) => Promise<boolean>;
  saveExistingRequest: (tabId: string) => Promise<boolean>;
  /** Creates an empty request directly in the tree and opens it. */
  createRequestIn: (
    collectionId: string,
    folderId: string | null,
    name: string,
  ) => Promise<void>;
  openRequest: (id: string) => Promise<void>;
  renameRequest: (id: string, name: string) => Promise<void>;
  deleteRequest: (id: string) => Promise<void>;
  duplicateRequest: (id: string) => Promise<void>;
  moveRequest: (id: string, collectionId: string, folderId: string | null) => Promise<void>;
  /** Swaps a node with its previous (-1) or next (+1) sibling. */
  reorderSibling: (
    id: string,
    kind: "collection" | "folder" | "request",
    direction: -1 | 1,
  ) => Promise<void>;

  loadHistory: (reset?: boolean) => Promise<void>;
  setHistoryFilter: (patch: { search?: string; method?: string }) => Promise<void>;
  recordExecution: (input: api.HistoryInput) => Promise<void>;
  deleteHistoryEntry: (id: string) => Promise<void>;
  clearHistory: () => Promise<void>;

  toggleExpanded: (id: string) => void;
  setExpanded: (id: string, value: boolean) => void;
  selectNode: (id: string | null) => void;
  setTreeQuery: (query: string) => void;
}

/** Best-effort UI-state persistence: a failed write must never block the user. */
function persist(key: string, value: string) {
  api.setAppState(key, value).catch(() => {});
}

/** Runs a storage call, turning any failure into a toast and a null result. */
async function attempt<T>(action: () => Promise<T>, what: string): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    const failure = describeFailure(error);
    notify(`${what}: ${failure.message}`, "error");
    return null;
  }
}

/**
 * Runs a command that returns nothing, and says whether it worked.
 *
 * A Rust `Result<()>` crosses the IPC boundary as JSON `null` — the very value
 * [`attempt`] returns when a call *failed*. Reading that null as failure made
 * every delete skip its own refresh: the row left the database and stayed on
 * screen, with no error to explain it. Success and failure have to be told
 * apart by whether the promise threw, not by what it resolved to.
 */
async function succeeded(action: () => Promise<unknown>, what: string): Promise<boolean> {
  try {
    await action();
    return true;
  } catch (error) {
    const failure = describeFailure(error);
    notify(`${what}: ${failure.message}`, "error");
    return false;
  }
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  ready: false,
  storageWarning: null,
  databasePath: null,

  workspaces: [],
  activeWorkspaceId: null,

  environments: [],
  activeEnvironmentId: null,
  editingEnvironmentId: null,
  editingCollectionId: null,
  collectionSection: "auth",
  gitOpen: false,
  globals: null,
  collectionVariables: {},
  secretStore: "",
  secretStoreDegraded: false,

  tree: EMPTY_TREE,
  expanded: {},
  selectedNodeId: null,
  treeQuery: "",

  history: [],
  historyLoading: false,
  historyExhausted: false,
  historySearch: "",
  historyMethod: "",

  init: async () => {
    const boot = await attempt(() => api.bootstrap(), "Could not open the database");
    if (!boot) {
      set({ ready: true });
      return;
    }

    if (boot.storageWarning) notify(boot.storageWarning, "warning");

    // A malformed payload must not take the window down with it.
    const state = boot.state ?? {};

    if (boot.secretStoreDegraded) {
      notify(
        "The system credential store is unavailable. Secrets will not be saved this session.",
        "warning",
      );
    }

    set({
      workspaces: boot.workspaces ?? [],
      activeWorkspaceId: boot.activeWorkspaceId ?? null,
      environments: boot.environments ?? [],
      activeEnvironmentId: boot.activeEnvironmentId ?? null,
      secretStore: boot.secretStore ?? "",
      secretStoreDegraded: boot.secretStoreDegraded ?? false,
      storageWarning: boot.storageWarning ?? null,
      databasePath: boot.databasePath ?? null,
      expanded: parseJson<Record<string, boolean>>(state[STATE_KEYS.expanded], {}),
    });

    restoreLayout(state);

    // Preferences before the first paint, so the window does not flash the
    // wrong theme or font size.
    useSettingsStore.getState().hydrate(state[STATE_KEYS.settings], "free");

    await get().refreshTree();
    await restoreOpenTabs(state);
    await get().loadHistory(true);

    set({ ready: true });
  },

  refreshTree: async () => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId) return;

    const tree = await attempt(
      () => api.loadWorkspaceTree(workspaceId),
      "Could not load collections",
    );
    if (tree) set({ tree });
  },

  selectWorkspace: async (id) => {
    if (get().activeWorkspaceId === id) return;

    // Environments belong to a workspace, so the selection cannot carry over.
    set({
      activeWorkspaceId: id,
      tree: EMPTY_TREE,
      history: [],
      environments: [],
      activeEnvironmentId: null,
    });
    persist(STATE_KEYS.workspace, id);
    persist(STATE_KEYS.environment, "");

    await get().refreshTree();
    await get().refreshEnvironments();
    await get().loadHistory(true);
  },

  refreshEnvironments: async () => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId) return;

    const environments = await attempt(
      () => api.listEnvironments(workspaceId),
      "Could not load environments",
    );
    if (!environments) return;

    // A selection that no longer exists must not linger.
    const activeId = get().activeEnvironmentId;
    const stillThere = environments.some((e) => e.id === activeId);
    set({
      environments,
      activeEnvironmentId: stillThere ? activeId : null,
    });
    if (!stillThere && activeId) persist(STATE_KEYS.environment, "");
  },

  selectEnvironment: (id) => {
    set({ activeEnvironmentId: id });
    persist(STATE_KEYS.environment, id ?? "");
  },

  chooseEnvironment: async (id) => {
    get().selectEnvironment(id);

    // Remember it against the collection being worked on. Choosing from the top
    // bar with nothing open is still just a selection — there is no collection
    // to attach it to.
    const app = useAppStore.getState();
    const collectionId = app.tabs.find((t) => t.id === app.activeTabId)?.saved?.collectionId;
    if (!collectionId) return;

    const updated = await attempt(
      () => api.setCollectionEnvironment(collectionId, id),
      "Could not remember the environment for this collection",
    );
    if (!updated) return;

    set((s) => ({
      tree: {
        ...s.tree,
        collections: s.tree.collections.map((c) => (c.id === collectionId ? updated : c)),
      },
    }));
  },

  applyCollectionEnvironment: (collectionId) => {
    const { tree, environments, activeEnvironmentId } = get();
    const wanted = tree.collections.find((c) => c.id === collectionId)?.environmentId ?? null;

    // A collection that has never chosen one keeps whatever is already active,
    // rather than clearing the selection out from under the user.
    if (!wanted || wanted === activeEnvironmentId) return;
    // It may have been deleted since it was remembered.
    if (!environments.some((e) => e.id === wanted)) return;

    get().selectEnvironment(wanted);
  },

  // Only one thing takes the main area at a time.
  openEnvironmentEditor: (id) => set({ editingEnvironmentId: id, editingCollectionId: null }),
  closeEnvironmentEditor: () => set({ editingEnvironmentId: null }),

  createEnvironment: async (name) => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId) return null;

    const created = await attempt(
      () => api.createEnvironment(workspaceId, name),
      "Could not create environment",
    );
    if (!created) return null;

    await get().refreshEnvironments();
    get().selectEnvironment(created.id);
    notify(`Environment “${created.name}” created`, "success");
    return created;
  },

  renameEnvironment: async (id, name) => {
    if (!(await attempt(() => api.renameEnvironment(id, name), "Could not rename environment"))) {
      return;
    }
    await get().refreshEnvironments();
  },

  deleteEnvironment: async (id) => {
    if (!(await succeeded(() => api.deleteEnvironment(id), "Could not delete environment"))) return;

    if (get().activeEnvironmentId === id) get().selectEnvironment(null);
    await get().refreshEnvironments();
    notify("Environment deleted", "success");
  },

  duplicateEnvironment: async (id) => {
    const copy = await attempt(
      () => api.duplicateEnvironment(id),
      "Could not duplicate environment",
    );
    if (!copy) return;
    await get().refreshEnvironments();
    notify(`Duplicated as “${copy.name}”`, "success");
  },

  saveEnvironmentVariables: async (id, variables) => {
    const saved = await attempt(
      () => api.setEnvironmentVariables(id, variables),
      "Could not save variables",
    );
    if (!saved) return false;

    // The same call saves an environment or a layer, so whichever holds this
    // id is the one to refresh. A layer left stale would keep reporting its
    // variables as missing in every highlighted field.
    set((s) => ({
      environments: s.environments.map((e) => (e.id === id ? saved : e)),
      globals: s.globals?.id === id ? saved : s.globals,
      collectionVariables: Object.fromEntries(
        Object.entries(s.collectionVariables).map(([key, layer]) =>
          layer.id === id ? [key, saved] : [key, layer],
        ),
      ),
    }));

    notify(saved.name === "Globals" ? "Globals saved" : "Variables saved", "success");
    return true;
  },

  createWorkspace: async (name) => {
    const created = await attempt(() => api.createWorkspace(name), "Could not create workspace");
    if (!created) return;
    set((s) => ({ workspaces: [...s.workspaces, created] }));
    notify(`Workspace “${created.name}” created`, "success");
    await get().selectWorkspace(created.id);
  },

  renameWorkspace: async (id, name) => {
    const updated = await attempt(
      () => api.renameWorkspace(id, name),
      "Could not rename workspace",
    );
    if (!updated) return;
    set((s) => ({ workspaces: s.workspaces.map((w) => (w.id === id ? updated : w)) }));
  },

  deleteWorkspace: async (id) => {
    if (!(await succeeded(() => api.deleteWorkspace(id), "Could not delete workspace"))) return;

    const remaining = get().workspaces.filter((w) => w.id !== id);
    set({ workspaces: remaining });
    notify("Workspace deleted", "success");

    if (get().activeWorkspaceId === id && remaining[0]) {
      set({ activeWorkspaceId: null });
      await get().selectWorkspace(remaining[0].id);
    }
  },

  createCollection: async (name) => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId) return null;

    const created = await attempt(
      () => api.createCollection(workspaceId, name),
      "Could not create collection",
    );
    if (!created) return null;

    await get().refreshTree();
    get().setExpanded(created.id, true);
    notify(`Collection “${created.name}” created`, "success");
    return created;
  },

  renameCollection: async (id, name) => {
    if (!(await attempt(() => api.renameCollection(id, name), "Could not rename collection"))) return;
    await get().refreshTree();
  },

  deleteCollection: async (id) => {
    if (!(await succeeded(() => api.deleteCollection(id), "Could not delete collection"))) return;
    detachDeletedRequests(get().tree, { collectionId: id });
    // Its settings would otherwise stay on screen with nothing behind them.
    if (get().editingCollectionId === id) set({ editingCollectionId: null });
    await get().refreshTree();
    notify("Collection deleted", "success");
  },

  duplicateCollection: async (id) => {
    const copy = await attempt(
      () => api.duplicateCollection(id),
      "Could not duplicate collection",
    );
    if (!copy) return;
    await get().refreshTree();
    notify(`Collection duplicated as “${copy.name}”`, "success");
  },

  exportCollectionToFolder: async (id, choose = false) => {
    // Never asked unless it has to be. A collection that already has a folder
    // uses it; one that does not gets a sensible place under the collections
    // root, created on the spot. The picker is for saying "somewhere else".
    const remembered = get().tree.collections.find((c) => c.id === id)?.folderPath ?? "";

    let path: string | null;
    if (choose) {
      path = await chooseFolder("Choose a folder for this collection");
    } else if (remembered !== "") {
      path = remembered;
    } else {
      path = await attempt(
        () => api.defaultCollectionFolder(id, useSettingsStore.getState().collectionsRoot),
        "Could not work out where to put this collection",
      );
    }
    if (!path) return;

    const report = await attempt(
      () => api.exportCollectionFolder(id, path),
      "Could not write the collection to that folder",
    );
    if (!report) return;

    // The collection now carries where it was written.
    await get().refreshTree();

    notify(
      `${report.collection} written to ${report.path} — ${report.requests} request${
        report.requests === 1 ? "" : "s"
      }, ${report.environments} environment${report.environments === 1 ? "" : "s"}. No credentials were included.`,
      "success",
    );
  },

  importCollectionFromFolder: async () => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId) return;

    const path = await chooseFolder("Choose a collection folder");
    if (!path) return;

    const report = await attempt(
      () => api.importCollectionFolder(path, workspaceId),
      "Could not read a collection from that folder",
    );
    if (!report) return;

    await get().refreshTree();
    await get().refreshEnvironments();

    // Warnings first: a partial import that only says "done" is a lie.
    for (const warning of report.warnings.slice(0, 3)) notify(warning, "warning");
    notify(
      `${report.collection} imported — ${report.requests} request${
        report.requests === 1 ? "" : "s"
      }. Secret variables came in empty; fill them in for this machine.`,
      "success",
    );
  },

  openCollectionSettings: (id, section = "auth") =>
    set({
      editingCollectionId: id,
      collectionSection: section,
      editingEnvironmentId: null,
      gitOpen: false,
    }),
  closeCollectionSettings: () => set({ editingCollectionId: null }),

  /**
   * Reads the layers, best effort.
   *
   * A failure leaves whatever was already loaded rather than clearing it:
   * showing every variable as missing because one read failed would be worse
   * than showing slightly stale values.
   */
  loadVariableLayers: async (collectionId) => {
    const workspaceId = get().activeWorkspaceId;
    if (workspaceId) {
      try {
        // Only when something came back. Writing an empty answer in would
        // leave the callers still asking — they load on demand, from an
        // effect, and an effect that never gets what it asked for re-runs.
        const globals = await api.getGlobals(workspaceId);
        if (globals) set({ globals });
      } catch {
        /* keep what is there */
      }
    }
    if (collectionId) {
      try {
        const layer = await api.getCollectionVariables(collectionId);
        if (layer) {
          set((s) => ({ collectionVariables: { ...s.collectionVariables, [collectionId]: layer } }));
        }
      } catch {
        /* keep what is there */
      }
    }
  },

  openGit: () => set({ gitOpen: true, editingCollectionId: null, editingEnvironmentId: null }),
  closeGit: () => set({ gitOpen: false }),

  saveCollectionAuth: async (id, auth) => {
    const updated = await attempt(
      () => api.setCollectionAuth(id, auth),
      "Could not save the collection's authorization",
    );
    if (!updated) return false;

    set((s) => ({
      tree: {
        ...s.tree,
        collections: s.tree.collections.map((c) => (c.id === id ? updated : c)),
      },
    }));
    notify("Authorization saved", "success");
    return true;
  },

  createFolder: async (collectionId, parentFolderId, name) => {
    const created = await attempt(
      () => api.createFolder(collectionId, parentFolderId, name),
      "Could not create folder",
    );
    if (!created) return;
    await get().refreshTree();
    get().setExpanded(created.id, true);
    if (parentFolderId) get().setExpanded(parentFolderId, true);
    get().setExpanded(collectionId, true);
  },

  renameFolder: async (id, name) => {
    if (!(await attempt(() => api.renameFolder(id, name), "Could not rename folder"))) return;
    await get().refreshTree();
  },

  deleteFolder: async (id) => {
    if (!(await succeeded(() => api.deleteFolder(id), "Could not delete folder"))) return;
    detachDeletedRequests(get().tree, { folderId: id });
    await get().refreshTree();
    notify("Folder deleted", "success");
  },

  duplicateFolder: async (id) => {
    if (!(await attempt(() => api.duplicateFolder(id), "Could not duplicate folder"))) return;
    await get().refreshTree();
    notify("Folder duplicated", "success");
  },

  moveFolder: async (id, collectionId, parentFolderId) => {
    if (
      !(await attempt(
        () => api.moveFolder(id, collectionId, parentFolderId),
        "Could not move folder",
      ))
    ) {
      return;
    }
    await get().refreshTree();
    notify("Folder moved", "success");
  },

  saveNewRequest: async (tabId, collectionId, folderId, name) => {
    const tab = useAppStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab) return false;

    const input = api.toRequestInput(tab.request, collectionId, folderId, name);
    const saved = await attempt(() => api.createRequest(input), "Could not save request");
    if (!saved) return false;

    useAppStore.getState().markTabSaved(tabId, saved);
    await get().refreshTree();
    get().setExpanded(collectionId, true);
    if (folderId) get().setExpanded(folderId, true);
    persistOpenTabs();
    notify("Request saved", "success");
    return true;
  },

  saveExistingRequest: async (tabId) => {
    const tab = useAppStore.getState().tabs.find((t) => t.id === tabId);
    if (!tab?.saved) return false;

    const input = api.toRequestInput(
      tab.request,
      tab.saved.collectionId,
      tab.saved.folderId,
      tab.request.name,
    );
    const saved = await attempt(
      () => api.updateRequest(tab.saved!.requestId, input),
      "Could not save request",
    );
    if (!saved) return false;

    useAppStore.getState().markTabSaved(tabId, saved);
    await get().refreshTree();
    notify("Request saved", "success");
    return true;
  },

  createRequestIn: async (collectionId, folderId, name) => {
    const blank = emptyRequest();
    const input = api.toRequestInput(blank, collectionId, folderId, name);

    const saved = await attempt(() => api.createRequest(input), "Could not create request");
    if (!saved) return;

    await get().refreshTree();
    get().setExpanded(collectionId, true);
    if (folderId) get().setExpanded(folderId, true);

    useAppStore.getState().openSavedRequest(saved);
    set({ selectedNodeId: saved.id });
    get().applyCollectionEnvironment(collectionId);
    persistOpenTabs();
  },

  openRequest: async (id) => {
    const saved = await attempt(() => api.getRequest(id), "Could not open request");
    if (!saved) return;
    useAppStore.getState().openSavedRequest(saved);
    set({ selectedNodeId: id });
    // The environment follows the work: opening a request switches to the one
    // its collection uses, so it never has to be chosen at the top by hand.
    get().applyCollectionEnvironment(saved.collectionId);
    persistOpenTabs();
  },

  renameRequest: async (id, name) => {
    const updated = await attempt(() => api.renameRequest(id, name), "Could not rename request");
    if (!updated) return;
    useAppStore.getState().renameTabRequest(id, updated.name);
    await get().refreshTree();
  },

  deleteRequest: async (id) => {
    if (!(await succeeded(() => api.deleteRequest(id), "Could not delete request"))) return;
    useAppStore.getState().detachSavedRequest(id);
    await get().refreshTree();
    persistOpenTabs();
    notify("Request deleted", "success");
  },

  duplicateRequest: async (id) => {
    const copy = await attempt(() => api.duplicateRequest(id), "Could not duplicate request");
    if (!copy) return;
    await get().refreshTree();
    notify(`Duplicated as “${copy.name}”`, "success");
  },

  moveRequest: async (id, collectionId, folderId) => {
    const moved = await attempt(
      () => api.moveRequest(id, collectionId, folderId),
      "Could not move request",
    );
    if (!moved) return;

    // A tab holding this request now points at a new location.
    const tab = useAppStore.getState().tabs.find((t) => t.saved?.requestId === id);
    if (tab) useAppStore.getState().markTabSaved(tab.id, moved);

    await get().refreshTree();
    notify("Request moved", "success");
  },

  reorderSibling: async (id, kind, direction) => {
    const { tree } = get();

    // Siblings are the rows that share a parent — collections share the
    // workspace, folders and requests share their container.
    let siblings: { id: string; sortOrder: number }[];
    if (kind === "collection") {
      siblings = tree.collections;
    } else if (kind === "folder") {
      const self = tree.folders.find((f) => f.id === id);
      if (!self) return;
      siblings = tree.folders.filter(
        (f) => f.collectionId === self.collectionId && f.parentFolderId === self.parentFolderId,
      );
    } else {
      const self = tree.requests.find((r) => r.id === id);
      if (!self) return;
      siblings = tree.requests.filter(
        (r) => r.collectionId === self.collectionId && r.folderId === self.folderId,
      );
    }

    const ordered = [...siblings].sort((a, b) => a.sortOrder - b.sortOrder);
    const index = ordered.findIndex((row) => row.id === id);
    const target = index + direction;
    if (index === -1 || target < 0 || target >= ordered.length) return;

    [ordered[index], ordered[target]] = [ordered[target], ordered[index]];
    const ids = ordered.map((row) => row.id);

    const call =
      kind === "collection"
        ? api.reorderCollections
        : kind === "folder"
          ? api.reorderFolders
          : api.reorderRequests;

    if (!(await succeeded(() => call(ids), "Could not reorder"))) return;
    await get().refreshTree();
  },

  loadHistory: async (reset = false) => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId || get().historyLoading) return;

    const offset = reset ? 0 : get().history.length;
    set({ historyLoading: true });

    const page = await attempt(
      () =>
        api.listHistory({
          workspaceId,
          search: get().historySearch || undefined,
          method: get().historyMethod || undefined,
          limit: HISTORY_PAGE_SIZE,
          offset,
        }),
      "Could not load history",
    );

    set((s) => ({
      historyLoading: false,
      history: page ? (reset ? page : [...s.history, ...page]) : s.history,
      historyExhausted: page ? page.length < HISTORY_PAGE_SIZE : s.historyExhausted,
    }));
  },

  setHistoryFilter: async (patch) => {
    set({
      historySearch: patch.search ?? get().historySearch,
      historyMethod: patch.method ?? get().historyMethod,
    });
    await get().loadHistory(true);
  },

  recordExecution: async (input) => {
    // Privacy setting: when history is off, nothing is written at all.
    if (!useSettingsStore.getState().recordHistory) return;

    try {
      const entry = await api.recordHistory(input);
      // Prepend so the panel shows it immediately, without a round trip.
      set((s) => ({ history: [entry, ...s.history] }));
    } catch {
      // History is a convenience; failing to record it must not disturb a run.
    }
  },

  deleteHistoryEntry: async (id) => {
    if (!(await succeeded(() => api.deleteHistoryEntry(id), "Could not delete entry"))) return;
    set((s) => ({ history: s.history.filter((e) => e.id !== id) }));
  },

  clearHistory: async () => {
    const workspaceId = get().activeWorkspaceId;
    if (!workspaceId) return;
    const result = await attempt(() => api.clearHistory(workspaceId), "Could not clear history");
    if (result === null) return;
    set({ history: [], historyExhausted: true });
    notify("History cleared", "success");
  },

  toggleExpanded: (id) => {
    const next = { ...get().expanded, [id]: !get().expanded[id] };
    set({ expanded: next });
    persist(STATE_KEYS.expanded, JSON.stringify(next));
  },

  setExpanded: (id, value) => {
    const next = { ...get().expanded, [id]: value };
    set({ expanded: next });
    persist(STATE_KEYS.expanded, JSON.stringify(next));
  },

  selectNode: (id) => set({ selectedNodeId: id }),
  setTreeQuery: (query) => set({ treeQuery: query }),
}));

// ---------------------------------------------------------------------------
// Derived views
// ---------------------------------------------------------------------------

export function useCollectionTree(): CollectionNode[] {
  const tree = useLibraryStore((s) => s.tree);
  const query = useLibraryStore((s) => s.treeQuery);
  return filterTree(sortChildren(buildTree(tree)) as CollectionNode[], query);
}

export function useActiveWorkspace(): api.Workspace | null {
  return useLibraryStore(
    (s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? null,
  );
}

export function useActiveEnvironment(): api.Environment | null {
  return useLibraryStore(
    (s) => s.environments.find((e) => e.id === s.activeEnvironmentId) ?? null,
  );
}

// ---------------------------------------------------------------------------
// State restore
// ---------------------------------------------------------------------------

function parseJson<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function restoreLayout(state: Record<string, string>) {
  const app = useAppStore.getState();

  const width = Number(state[STATE_KEYS.sidebarWidth]);
  if (Number.isFinite(width) && width >= SIDEBAR_MIN_WIDTH && width <= SIDEBAR_MAX_WIDTH) {
    app.setSidebarWidth(width);
  }
  if (state[STATE_KEYS.sidebarCollapsed] === "true") {
    app.setSidebarCollapsed(true);
  }
}

/**
 * Reopens the tabs from last session.
 *
 * Only saved requests are restored — an unsaved scratch tab has nothing to
 * restore from, and inventing one would risk showing stale contents as if they
 * had been stored. Requests deleted meanwhile are skipped silently.
 */
async function restoreOpenTabs(state: Record<string, string>) {
  const ids = parseJson<string[]>(state[STATE_KEYS.openRequests], []);
  if (ids.length === 0) return;

  const loaded: SavedRequest[] = [];
  for (const id of ids) {
    try {
      loaded.push(await api.getRequest(id));
    } catch {
      // Deleted since last run.
    }
  }
  if (loaded.length === 0) return;

  const tabs = loaded.map((saved) =>
    newTabState(fromSavedRequest(saved), {
      requestId: saved.id,
      collectionId: saved.collectionId,
      folderId: saved.folderId,
    }),
  );

  const activeRequestId = state[STATE_KEYS.activeRequest];
  const active = tabs.find((t) => t.saved?.requestId === activeRequestId) ?? tabs[0];
  useAppStore.getState().setTabs(tabs, active.id);
}

/**
 * Keeps the environment pointed at whatever the active tab belongs to.
 *
 * Applying it inside `openRequest` alone covered only the first open. Every
 * other way the front tab changes — clicking between tabs already open,
 * closing one, and rebuilding them all at launch — left the picker showing the
 * environment from whatever was open before, which is the state a user reads
 * as "it did not pick anything up".
 *
 * Subscribing is what makes this one rule instead of a call to remember at
 * each of those sites.
 */
useAppStore.subscribe((state, previous) => {
  if (state.activeTabId === previous.activeTabId) return;

  const collectionId = state.tabs.find((t) => t.id === state.activeTabId)?.saved?.collectionId;
  // An unsaved tab belongs to no collection, so there is nothing to follow.
  if (!collectionId) return;

  useLibraryStore.getState().applyCollectionEnvironment(collectionId);
});

let lastPersistedTabs = "";

/**
 * Writes the current tab set so the next launch can rebuild it.
 *
 * Called on every store change, so it compares first: editing a URL changes
 * the tabs array on each keystroke but not which requests are open, and that
 * must not turn into two database writes per character.
 */
export function persistOpenTabs() {
  const { tabs, activeTabId } = useAppStore.getState();
  const savedIds = tabs.map((t) => t.saved?.requestId).filter((id): id is string => !!id);
  const active = tabs.find((t) => t.id === activeTabId)?.saved?.requestId ?? "";

  const signature = JSON.stringify([savedIds, active]);
  if (signature === lastPersistedTabs) return;
  lastPersistedTabs = signature;

  persist(STATE_KEYS.openRequests, JSON.stringify(savedIds));
  persist(STATE_KEYS.activeRequest, active);
}

export function persistSidebar(width: number, collapsed: boolean) {
  persist(STATE_KEYS.sidebarWidth, String(width));
  persist(STATE_KEYS.sidebarCollapsed, String(collapsed));
}

/**
 * Cuts tabs loose from rows that a cascade delete has just removed, so the
 * editor keeps the user's text instead of silently writing to a dead row.
 */
function detachDeletedRequests(
  tree: WorkspaceTree,
  scope: { collectionId?: string; folderId?: string },
) {
  const app = useAppStore.getState();

  const folderIds = new Set<string>();
  if (scope.folderId) {
    const collect = (parent: string) => {
      folderIds.add(parent);
      tree.folders
        .filter((f) => f.parentFolderId === parent)
        .forEach((child) => collect(child.id));
    };
    collect(scope.folderId);
  }

  for (const request of tree.requests) {
    const hit =
      (scope.collectionId && request.collectionId === scope.collectionId) ||
      (request.folderId && folderIds.has(request.folderId));
    if (hit) app.detachSavedRequest(request.id);
  }
}

export type { Collection, Folder, HistoryEntry, SavedRequest };
