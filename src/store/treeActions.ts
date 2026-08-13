/**
 * The flows behind the sidebar's context menus.
 *
 * Each one is a dialog plus a store call, kept out of the components so the
 * tree stays a rendering concern and the confirmations stay consistent.
 */
import {
  askWhereToMove,
  confirmAction,
  promptForName,
} from "./dialogStore";
import { useLibraryStore } from "./libraryStore";

const library = () => useLibraryStore.getState();

type NodeKind = "collection" | "folder" | "request";

/** Reordering without drag & drop: predictable, and it cannot half-apply. */
export function moveUp(id: string, kind: NodeKind) {
  return library().reorderSibling(id, kind, -1);
}

export function moveDown(id: string, kind: NodeKind) {
  return library().reorderSibling(id, kind, 1);
}

// ---------------------------------------------------------------------------
// Collections
// ---------------------------------------------------------------------------

export async function newCollection() {
  const name = await promptForName({
    title: "New Collection",
    initialValue: "New Collection",
    placeholder: "e.g. Test API",
  });
  if (name) await library().createCollection(name);
}

export async function renameCollection(id: string, currentName: string) {
  const name = await promptForName({
    title: "Rename Collection",
    initialValue: currentName,
    confirmLabel: "Rename",
  });
  if (name && name !== currentName) await library().renameCollection(id, name);
}

export async function deleteCollection(id: string, name: string) {
  const confirmed = await confirmAction({
    title: "Delete Collection?",
    message: `“${name}” will be deleted.`,
    detail: "This will also delete all folders and requests inside it.",
    confirmLabel: "Delete Collection",
  });
  if (confirmed) await library().deleteCollection(id);
}

export async function duplicateCollection(id: string) {
  await library().duplicateCollection(id);
}

/** Writes a collection out as a folder of files, for a repository. */
export async function exportCollectionToFolder(id: string, choose = false) {
  await library().exportCollectionToFolder(id, choose);
}

/** Reads a collection folder back in, as a new collection. */
export async function importCollectionFromFolder() {
  await library().importCollectionFromFolder();
}

// ---------------------------------------------------------------------------
// Folders
// ---------------------------------------------------------------------------

export async function newFolder(collectionId: string, parentFolderId: string | null) {
  const name = await promptForName({
    title: "New Folder",
    initialValue: "New Folder",
  });
  if (name) await library().createFolder(collectionId, parentFolderId, name);
}

export async function renameFolder(id: string, currentName: string) {
  const name = await promptForName({
    title: "Rename Folder",
    initialValue: currentName,
    confirmLabel: "Rename",
  });
  if (name && name !== currentName) await library().renameFolder(id, name);
}

export async function deleteFolder(id: string, name: string) {
  const confirmed = await confirmAction({
    title: "Delete Folder?",
    message: `“${name}” will be deleted.`,
    detail: "Requests inside this folder will also be deleted.",
    confirmLabel: "Delete Folder",
  });
  if (confirmed) await library().deleteFolder(id);
}

export async function duplicateFolder(id: string) {
  await library().duplicateFolder(id);
}

export async function moveFolder(id: string) {
  const target = await askWhereToMove({
    title: "Move Folder",
    // A folder cannot become its own descendant; the picker hides its subtree.
    excludeFolderId: id,
  });
  if (target) await library().moveFolder(id, target.collectionId, target.folderId);
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export async function newRequest(collectionId: string, folderId: string | null) {
  const name = await promptForName({
    title: "New Request",
    initialValue: "New Request",
  });
  if (name) await library().createRequestIn(collectionId, folderId, name);
}

export async function renameRequest(id: string, currentName: string) {
  const name = await promptForName({
    title: "Rename Request",
    initialValue: currentName,
    confirmLabel: "Rename",
  });
  if (name && name !== currentName) await library().renameRequest(id, name);
}

export async function deleteRequest(id: string, name: string) {
  const confirmed = await confirmAction({
    title: "Delete Request?",
    message: `“${name}” will be deleted.`,
    confirmLabel: "Delete Request",
  });
  if (confirmed) await library().deleteRequest(id);
}

export async function duplicateRequest(id: string) {
  await library().duplicateRequest(id);
}

export async function moveRequest(id: string) {
  const target = await askWhereToMove({ title: "Move Request" });
  if (target) await library().moveRequest(id, target.collectionId, target.folderId);
}
