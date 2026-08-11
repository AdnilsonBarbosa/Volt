/**
 * Deciding which requests a run covers, and in what order.
 *
 * Pure: it turns a tree plus a starting point into a flat, ordered list. The
 * order matters — a run that creates a resource and then reads it only works
 * if the collection's own order is honoured, so requests come before
 * subfolders at every level, and stored `sortOrder` decides within each.
 */
import type { RequestSummary, WorkspaceTree } from "../storage";
import type { RunItem } from "./types";

const bySortOrder = <T extends { sortOrder: number }>(a: T, b: T) => a.sortOrder - b.sortOrder;

export interface RunTarget {
  kind: "collection" | "folder";
  id: string;
}

/** Human-readable location of a request, for the results list. */
function pathOf(
  tree: WorkspaceTree,
  request: RequestSummary,
): string {
  const collection = tree.collections.find((c) => c.id === request.collectionId);
  const segments: string[] = [];

  let folderId = request.folderId;
  const guard = new Set<string>();
  while (folderId && !guard.has(folderId)) {
    guard.add(folderId);
    const folder = tree.folders.find((f) => f.id === folderId);
    if (!folder) break;
    segments.unshift(folder.name);
    folderId = folder.parentFolderId;
  }

  return [collection?.name ?? "Unknown", ...segments].join(" / ");
}

/**
 * Every request under a target, depth-first in the order the sidebar shows.
 *
 * Requests at a level come before that level's subfolders, which is what makes
 * a run read the same way as the tree.
 */
export function collectRequests(tree: WorkspaceTree, target: RunTarget): RequestSummary[] {
  const out: RequestSummary[] = [];

  const requestsIn = (collectionId: string, folderId: string | null) =>
    tree.requests
      .filter((r) => r.collectionId === collectionId && r.folderId === folderId)
      .sort(bySortOrder);

  const foldersIn = (collectionId: string, parentFolderId: string | null) =>
    tree.folders
      .filter((f) => f.collectionId === collectionId && f.parentFolderId === parentFolderId)
      .sort(bySortOrder);

  const walkFolder = (collectionId: string, folderId: string, depth: number) => {
    // A malformed tree could nest without end.
    if (depth > 25) return;
    out.push(...requestsIn(collectionId, folderId));
    for (const child of foldersIn(collectionId, folderId)) {
      walkFolder(collectionId, child.id, depth + 1);
    }
  };

  if (target.kind === "collection") {
    const collection = tree.collections.find((c) => c.id === target.id);
    if (!collection) return [];

    out.push(...requestsIn(collection.id, null));
    for (const folder of foldersIn(collection.id, null)) {
      walkFolder(collection.id, folder.id, 0);
    }
    return out;
  }

  const folder = tree.folders.find((f) => f.id === target.id);
  if (!folder) return [];
  walkFolder(folder.collectionId, folder.id, 0);
  return out;
}

/** Attaches the readable path each result is labelled with. */
export function toRunItems(
  tree: WorkspaceTree,
  requests: RequestSummary[],
): Omit<RunItem, "request">[] {
  return requests.map((request) => ({
    id: request.id,
    name: request.name,
    path: pathOf(tree, request),
  }));
}

/** The name shown as the run's title. */
export function targetName(tree: WorkspaceTree, target: RunTarget): string {
  if (target.kind === "collection") {
    return tree.collections.find((c) => c.id === target.id)?.name ?? "Collection";
  }
  return tree.folders.find((f) => f.id === target.id)?.name ?? "Folder";
}
