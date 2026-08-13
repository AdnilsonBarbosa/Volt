import { create } from "zustand";
import { nanoid } from "nanoid";
import type { BodySpec, HttpResult, KeyValue, RequestSpec } from "../core/types";
import { emptyAuth } from "../core/types";
import { emptyOutcome, type TestOutcome } from "../core/tests/types";
import { paramsFromUrl, urlFromParams } from "../core/urlSync";
import { fromSavedRequest, type SavedRequest } from "../core/storage";
import { useSettingsStore } from "./settingsStore";

// A new request carries no body. `raw` holds a starting scaffold so switching
// to JSON is not an empty editor, but nothing is sent until a type is chosen.
const DEFAULT_BODY: BodySpec = {
  type: "none",
  raw: "{\n  \n}",
  form: [],
  graphqlVariables: "",
};

export const SIDEBAR_MIN_WIDTH = 180;
export const SIDEBAR_MAX_WIDTH = 480;

export function createKeyValue(key = "", value = "", enabled = true): KeyValue {
  return { id: nanoid(8), key, value, enabled };
}

/**
 * A blank request.
 *
 * Timeout and redirect handling come from the user's preferences, which is
 * what makes those settings mean anything.
 */
export function emptyRequest(): RequestSpec {
  const { defaultTimeoutMs, followRedirects } = useSettingsStore.getState();

  return {
    id: nanoid(10),
    name: "Untitled Request",
    method: "GET",
    url: "",
    headers: [createKeyValue()],
    params: [createKeyValue()],
    body: { ...DEFAULT_BODY, form: [createKeyValue()] },
    // Inherit, not none: a new request in a collection that already defines a
    // token should send it without being told to, which is what people arriving
    // from Postman expect. With no collection behind it, inherit sends nothing
    // — the same as none.
    auth: { ...emptyAuth(), type: "inherit" },
    timeoutMs: defaultTimeoutMs,
    followRedirects,
  };
}

/** Where a tab's request lives in the library, once it has been saved. */
export interface SavedLocation {
  requestId: string;
  collectionId: string;
  folderId: string | null;
}

export interface TabState {
  /** Stable for the life of the tab, independent of the request's id. */
  id: string;
  request: RequestSpec;
  dirty: boolean;
  running: boolean;
  response: HttpResult | null;
  /** What the request's assertions and captures made of the last response. */
  tests: TestOutcome;
  activeConfigTab: string;
  saved: SavedLocation | null;
}

function newTabState(request: RequestSpec, saved: SavedLocation | null = null): TabState {
  return {
    id: nanoid(10),
    request,
    dirty: false,
    running: false,
    response: null,
    tests: emptyOutcome(),
    activeConfigTab: "params",
    saved,
  };
}

interface AppState {
  tabs: TabState[];
  activeTabId: string | null;
  sidebarCollapsed: boolean;
  sidebarWidth: number;

  newTab: () => string;
  closeTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  duplicateTab: (id: string) => void;
  setActiveTab: (id: string) => void;

  /** Opens a stored request, focusing it if a tab already holds it. */
  openSavedRequest: (saved: SavedRequest) => string;
  /** Opens contents that are not (yet) backed by a stored request. */
  openRequestSpec: (request: RequestSpec) => string;
  /**
   * Replaces a tab's method, URL, params, headers, body and auth in one go,
   * keeping its name and its link to a saved request.
   */
  applyRequestParts: (
    tabId: string,
    parts: Pick<RequestSpec, "method" | "url" | "params" | "headers" | "body" | "auth">,
  ) => void;
  /** Replaces a tab's contents without changing its identity. */
  replaceTabRequest: (tabId: string, request: RequestSpec, saved: SavedLocation | null) => void;
  /** Records that a tab's contents now match what is stored. */
  markTabSaved: (tabId: string, saved: SavedRequest) => void;
  /** Drops the link to a deleted request, leaving the editor contents alone. */
  detachSavedRequest: (requestId: string) => void;
  renameTabRequest: (requestId: string, name: string) => void;

  updateRequest: (tabId: string, updater: (req: RequestSpec) => RequestSpec) => void;
  updateTabField: <K extends keyof TabState>(tabId: string, key: K, value: TabState[K]) => void;
  updateUrl: (tabId: string, url: string) => void;
  updateParams: (tabId: string, params: KeyValue[]) => void;

  setSidebarCollapsed: (v: boolean) => void;
  setSidebarWidth: (w: number) => void;
  setTabs: (tabs: TabState[], activeTabId: string | null) => void;
}

/** Applies a change to one tab, leaving the others untouched. */
function patchTab(
  tabs: TabState[],
  tabId: string,
  patch: (tab: TabState) => TabState,
): TabState[] {
  return tabs.map((tab) => (tab.id === tabId ? patch(tab) : tab));
}

export const useAppStore = create<AppState>((set, get) => ({
  tabs: [],
  activeTabId: null,
  sidebarCollapsed: false,
  sidebarWidth: 240,

  newTab: () => {
    const tab = newTabState(emptyRequest());
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  closeTab: (id) => {
    const { tabs, activeTabId } = get();
    const index = tabs.findIndex((t) => t.id === id);
    if (index === -1) return;

    const next = tabs.filter((t) => t.id !== id);
    let nextActive = activeTabId;
    if (activeTabId === id) {
      const neighbour = tabs[index - 1] ?? tabs[index + 1];
      nextActive = neighbour ? neighbour.id : null;
    }
    set({ tabs: next, activeTabId: nextActive });
  },

  closeOtherTabs: (id) => {
    const kept = get().tabs.filter((t) => t.id === id);
    // The surviving tab is always the active one — anything else would leave
    // activeTabId pointing at a tab that no longer exists.
    set({ tabs: kept, activeTabId: kept.length > 0 ? id : null });
  },

  closeAllTabs: () => set({ tabs: [], activeTabId: null }),

  duplicateTab: (id) => {
    const source = get().tabs.find((t) => t.id === id);
    if (!source) return;

    const clone = structuredClone(source.request);
    clone.id = nanoid(10);
    clone.name = `${source.request.name} Copy`;

    // A duplicate is a new, unsaved request: it must not overwrite the original.
    const tab = { ...newTabState(clone, null), dirty: true };
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
  },

  setActiveTab: (id) => set({ activeTabId: id }),

  openSavedRequest: (saved) => {
    const existing = get().tabs.find((t) => t.saved?.requestId === saved.id);
    if (existing) {
      set({ activeTabId: existing.id });
      return existing.id;
    }

    const tab = newTabState(fromSavedRequest(saved), {
      requestId: saved.id,
      collectionId: saved.collectionId,
      folderId: saved.folderId,
    });
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  openRequestSpec: (request) => {
    const tab = newTabState({ ...request, id: nanoid(10) }, null);
    set((s) => ({ tabs: [...s.tabs, tab], activeTabId: tab.id }));
    return tab.id;
  },

  applyRequestParts: (tabId, parts) =>
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, (tab) => ({
        ...tab,
        dirty: true,
        request: {
          ...tab.request,
          method: parts.method,
          url: parts.url,
          // Keep a trailing blank row so the tables stay typeable.
          params: [...parts.params, createKeyValue()],
          headers: [...parts.headers, createKeyValue()],
          body: parts.body,
          auth: parts.auth,
        },
      })),
    })),

  replaceTabRequest: (tabId, request, saved) =>
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, (tab) => ({
        ...tab,
        request,
        saved,
        dirty: false,
        response: null,
        tests: emptyOutcome(),
      })),
    })),

  markTabSaved: (tabId, saved) =>
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, (tab) => ({
        ...tab,
        dirty: false,
        request: { ...tab.request, id: saved.id, name: saved.name },
        saved: {
          requestId: saved.id,
          collectionId: saved.collectionId,
          folderId: saved.folderId,
        },
      })),
    })),

  detachSavedRequest: (requestId) =>
    set((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.saved?.requestId === requestId ? { ...tab, saved: null, dirty: true } : tab,
      ),
    })),

  renameTabRequest: (requestId, name) =>
    set((s) => ({
      tabs: s.tabs.map((tab) =>
        tab.saved?.requestId === requestId
          ? { ...tab, request: { ...tab.request, name } }
          : tab,
      ),
    })),

  updateRequest: (tabId, updater) =>
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, (tab) => ({
        ...tab,
        request: updater(tab.request),
        dirty: true,
      })),
    })),

  updateTabField: (tabId, key, value) =>
    set((s) => ({ tabs: patchTab(s.tabs, tabId, (tab) => ({ ...tab, [key]: value })) })),

  updateUrl: (tabId, url) =>
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, (tab) => ({
        ...tab,
        dirty: true,
        request: {
          ...tab.request,
          url,
          params: paramsFromUrl(url, tab.request.params, createKeyValue),
        },
      })),
    })),

  updateParams: (tabId, params) =>
    set((s) => ({
      tabs: patchTab(s.tabs, tabId, (tab) => ({
        ...tab,
        dirty: true,
        request: { ...tab.request, params, url: urlFromParams(tab.request.url, params) },
      })),
    })),

  setSidebarCollapsed: (v) => set({ sidebarCollapsed: v }),
  setSidebarWidth: (w) =>
    set({ sidebarWidth: Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, Math.round(w))) }),

  setTabs: (tabs, activeTabId) => set({ tabs, activeTabId }),
}));

/** Selector-scoped so a component only re-renders when the active tab changes. */
export function useActiveTab(): TabState | null {
  return useAppStore((s) => s.tabs.find((t) => t.id === s.activeTabId) ?? null);
}

export { newTabState };
