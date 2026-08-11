/**
 * Save, Save As and close-with-unsaved-changes.
 *
 * Plain functions rather than a hook: the same flows are triggered from a
 * button, a keyboard shortcut and a tab's close icon.
 */
import { useAppStore } from "./appStore";
import { useLibraryStore, persistOpenTabs } from "./libraryStore";
import { askAboutUnsavedChanges, askWhereToSave } from "./dialogStore";
import { notify } from "../core/notify";

const app = () => useAppStore.getState();
const library = () => useLibraryStore.getState();

/**
 * Saves a tab, asking where to put it the first time.
 * Returns false when the user cancels or the write fails.
 */
export async function saveTab(tabId: string): Promise<boolean> {
  const tab = app().tabs.find((t) => t.id === tabId);
  if (!tab) return false;

  if (tab.saved) {
    return library().saveExistingRequest(tabId);
  }

  const target = await askWhereToSave({ initialName: tab.request.name });
  if (!target) return false;

  return library().saveNewRequest(tabId, target.collectionId, target.folderId, target.name);
}

/**
 * Stores the current contents as a new request. The original row is left
 * exactly as it was; the tab follows the copy.
 */
export async function saveTabAs(tabId: string): Promise<boolean> {
  const tab = app().tabs.find((t) => t.id === tabId);
  if (!tab) return false;

  const target = await askWhereToSave({
    title: "Save As",
    initialName: tab.saved ? `${tab.request.name} Copy` : tab.request.name,
  });
  if (!target) return false;

  return library().saveNewRequest(tabId, target.collectionId, target.folderId, target.name);
}

/** Closes a tab, offering to save first when there are unsaved changes. */
export async function closeTabSafely(tabId: string): Promise<void> {
  const tab = app().tabs.find((t) => t.id === tabId);
  if (!tab) return;

  if (tab.dirty) {
    const choice = await askAboutUnsavedChanges(tab.request.name);
    if (choice === "cancel") return;
    if (choice === "save" && !(await saveTab(tabId))) return;
  }

  app().closeTab(tabId);
  persistOpenTabs();
}

/** Closes several tabs, asking about each one that has unsaved work. */
export async function closeTabsSafely(tabIds: string[]): Promise<void> {
  for (const id of tabIds) {
    const before = app().tabs.length;
    await closeTabSafely(id);
    // The user cancelled: stop rather than pressing on through the rest.
    if (app().tabs.length === before) return;
  }
}

/** Ctrl+S on the focused tab. */
export async function saveActiveTab(): Promise<void> {
  const { activeTabId, tabs } = app();
  if (!activeTabId) return;

  const tab = tabs.find((t) => t.id === activeTabId);
  if (!tab) return;
  if (!tab.dirty && tab.saved) {
    notify("No changes to save", "info");
    return;
  }
  await saveTab(activeTabId);
}
