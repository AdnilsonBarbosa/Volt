/**
 * Builds the sidebar tree from the flat rows the database returns.
 *
 * Pure and synchronous: the store owns the data, this owns the shape.
 */
import type { Collection, Folder, RequestSummary, WorkspaceTree } from "./storage";
import type { HttpMethod } from "./types";

export interface CollectionNode {
  kind: "collection";
  id: string;
  name: string;
  children: TreeNode[];
}

export interface FolderNode {
  kind: "folder";
  id: string;
  name: string;
  collectionId: string;
  parentFolderId: string | null;
  children: TreeNode[];
}

export interface RequestNode {
  kind: "request";
  id: string;
  name: string;
  method: HttpMethod;
  url: string;
  collectionId: string;
  folderId: string | null;
}

export type TreeNode = CollectionNode | FolderNode | RequestNode;
export type ContainerNode = CollectionNode | FolderNode;

const bySortOrder = <T extends { sortOrder: number }>(a: T, b: T) => a.sortOrder - b.sortOrder;

function folderNode(folder: Folder): FolderNode {
  return {
    kind: "folder",
    id: folder.id,
    name: folder.name,
    collectionId: folder.collectionId,
    parentFolderId: folder.parentFolderId,
    children: [],
  };
}

function requestNode(request: RequestSummary): RequestNode {
  return {
    kind: "request",
    id: request.id,
    name: request.name,
    method: request.method,
    url: request.url,
    collectionId: request.collectionId,
    folderId: request.folderId,
  };
}

/**
 * Assembles collections, folders and requests into one tree.
 *
 * Rows whose parent is missing are attached to their collection root rather
 * than dropped — a visible orphan can be fixed by the user, an invisible one
 * cannot.
 */
export function buildTree(data: WorkspaceTree): CollectionNode[] {
  const collections = new Map<string, CollectionNode>();
  for (const collection of [...data.collections].sort(bySortOrder)) {
    collections.set(collection.id, {
      kind: "collection",
      id: collection.id,
      name: collection.name,
      children: [],
    });
  }

  const folders = new Map<string, FolderNode>();
  const sortedFolders = [...data.folders].sort(bySortOrder);
  for (const folder of sortedFolders) {
    folders.set(folder.id, folderNode(folder));
  }

  for (const folder of sortedFolders) {
    const node = folders.get(folder.id)!;
    const parent = folder.parentFolderId ? folders.get(folder.parentFolderId) : undefined;
    const target = parent ?? collections.get(folder.collectionId);
    target?.children.push(node);
  }

  for (const request of [...data.requests].sort(bySortOrder)) {
    const node = requestNode(request);
    const parent = request.folderId ? folders.get(request.folderId) : undefined;
    const target = parent ?? collections.get(request.collectionId);
    target?.children.push(node);
  }

  return [...collections.values()];
}

/** Folders sort above requests; siblings keep their stored order. */
export function sortChildren(nodes: TreeNode[]): TreeNode[] {
  return nodes.map((node) => {
    if (node.kind === "request") return node;
    const children = [...node.children];
    children.sort((a, b) => {
      const rank = (n: TreeNode) => (n.kind === "request" ? 1 : 0);
      return rank(a) - rank(b);
    });
    return { ...node, children: sortChildren(children) };
  });
}

/**
 * Keeps every node matching the query plus the ancestors needed to reach it.
 * An empty query returns the tree unchanged.
 */
export function filterTree(nodes: CollectionNode[], query: string): CollectionNode[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return nodes;

  const matches = (node: TreeNode) =>
    node.name.toLowerCase().includes(needle) ||
    (node.kind === "request" && node.url.toLowerCase().includes(needle));

  const walk = (node: TreeNode): TreeNode | null => {
    if (node.kind === "request") return matches(node) ? node : null;

    const children = node.children.map(walk).filter((c): c is TreeNode => c !== null);
    if (children.length === 0 && !matches(node)) return null;
    return { ...node, children };
  };

  return nodes
    .map(walk)
    .filter((n): n is CollectionNode => n !== null && n.kind === "collection");
}

/** Every folder id in the tree — used to expand everything while searching. */
export function allContainerIds(nodes: TreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (node: TreeNode) => {
    if (node.kind === "request") return;
    ids.push(node.id);
    node.children.forEach(walk);
  };
  nodes.forEach(walk);
  return ids;
}

/** Human-readable location, e.g. `Test API / Users`. */
export function pathToFolder(
  collections: Collection[],
  folders: Folder[],
  collectionId: string,
  folderId: string | null,
): string {
  const collection = collections.find((c) => c.id === collectionId);
  const segments: string[] = [];

  let current = folderId ? folders.find((f) => f.id === folderId) : undefined;
  const guard = new Set<string>();
  while (current && !guard.has(current.id)) {
    guard.add(current.id);
    segments.unshift(current.name);
    current = current.parentFolderId
      ? folders.find((f) => f.id === current!.parentFolderId)
      : undefined;
  }

  return [collection?.name ?? "Unknown collection", ...segments].join(" / ");
}
