import { describe, expect, it } from "vitest";
import { allContainerIds, buildTree, filterTree, pathToFolder, sortChildren } from "./tree";
import type { Collection, Folder, RequestSummary, WorkspaceTree } from "./storage";

const collection = (id: string, name: string, sortOrder = 0): Collection => ({
  id,
  workspaceId: "ws-1",
  name,
  description: "",
  sortOrder,
  createdAt: 0,
  updatedAt: 0,
});

const folder = (
  id: string,
  name: string,
  collectionId: string,
  parentFolderId: string | null = null,
  sortOrder = 0,
): Folder => ({
  id,
  collectionId,
  parentFolderId,
  name,
  sortOrder,
  createdAt: 0,
  updatedAt: 0,
});

const request = (
  id: string,
  name: string,
  collectionId: string,
  folderId: string | null = null,
  sortOrder = 0,
): RequestSummary => ({
  id,
  collectionId,
  folderId,
  name,
  method: "GET",
  url: `https://a.dev/${name}`,
  sortOrder,
});

const tree = (partial: Partial<WorkspaceTree>): WorkspaceTree => ({
  collections: [],
  folders: [],
  requests: [],
  ...partial,
});

describe("buildTree", () => {
  it("nests folders and requests under their parents", () => {
    const result = buildTree(
      tree({
        collections: [collection("c1", "Test API")],
        folders: [folder("f1", "Users", "c1"), folder("f2", "Admin", "c1", "f1")],
        requests: [
          request("r1", "List", "c1", "f1"),
          request("r2", "Promote", "c1", "f2"),
          request("r3", "Ping", "c1", null),
        ],
      }),
    );

    expect(result).toHaveLength(1);
    const users = result[0].children.find((n) => n.id === "f1");
    expect(users?.kind).toBe("folder");

    const admin = users?.kind === "folder" ? users.children.find((n) => n.id === "f2") : undefined;
    expect(admin?.kind).toBe("folder");
    expect(admin?.kind === "folder" ? admin.children.map((c) => c.id) : []).toEqual(["r2"]);

    // The root-level request stays on the collection.
    expect(result[0].children.some((n) => n.id === "r3")).toBe(true);
  });

  it("respects the stored order rather than insertion order", () => {
    const result = buildTree(
      tree({
        collections: [collection("c1", "B", 1), collection("c2", "A", 0)],
      }),
    );
    expect(result.map((c) => c.name)).toEqual(["A", "B"]);
  });

  it("keeps an orphaned request visible at the collection root", () => {
    const result = buildTree(
      tree({
        collections: [collection("c1", "Test API")],
        requests: [request("r1", "Lost", "c1", "missing-folder")],
      }),
    );
    expect(result[0].children.map((n) => n.id)).toEqual(["r1"]);
  });

  it("returns an empty list when there are no collections", () => {
    expect(buildTree(tree({}))).toEqual([]);
  });
});

describe("sortChildren", () => {
  it("puts folders above requests", () => {
    const built = buildTree(
      tree({
        collections: [collection("c1", "Test API")],
        folders: [folder("f1", "Users", "c1", null, 1)],
        requests: [request("r1", "Ping", "c1", null, 0)],
      }),
    );
    const sorted = sortChildren(built);
    expect(sorted[0].kind === "collection" ? sorted[0].children.map((c) => c.kind) : []).toEqual([
      "folder",
      "request",
    ]);
  });
});

describe("filterTree", () => {
  const built = () =>
    buildTree(
      tree({
        collections: [collection("c1", "Test API"), collection("c2", "Other")],
        folders: [folder("f1", "Users", "c1")],
        requests: [request("r1", "List Users", "c1", "f1"), request("r2", "Ping", "c2")],
      }),
    );

  it("returns everything for an empty query", () => {
    expect(filterTree(built(), "  ")).toHaveLength(2);
  });

  it("keeps the ancestors of a matching request", () => {
    const result = filterTree(built(), "list");
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("c1");
    const users = result[0].children[0];
    expect(users.kind === "folder" ? users.children.map((c) => c.id) : []).toEqual(["r1"]);
  });

  it("matches on the URL as well as the name", () => {
    const result = filterTree(built(), "a.dev/Ping");
    expect(result.map((c) => c.id)).toEqual(["c2"]);
  });

  it("keeps a matching collection even when nothing inside matches", () => {
    const result = filterTree(built(), "Other");
    expect(result.map((c) => c.id)).toEqual(["c2"]);
  });

  it("returns nothing when there is no match", () => {
    expect(filterTree(built(), "zzz")).toEqual([]);
  });
});

describe("allContainerIds", () => {
  it("lists collections and folders but not requests", () => {
    const built = buildTree(
      tree({
        collections: [collection("c1", "Test API")],
        folders: [folder("f1", "Users", "c1")],
        requests: [request("r1", "List", "c1", "f1")],
      }),
    );
    expect(allContainerIds(built).sort()).toEqual(["c1", "f1"]);
  });
});

describe("pathToFolder", () => {
  const collections = [collection("c1", "Test API")];
  const folders = [folder("f1", "Users", "c1"), folder("f2", "Admin", "c1", "f1")];

  it("describes the collection root", () => {
    expect(pathToFolder(collections, folders, "c1", null)).toBe("Test API");
  });

  it("describes a nested folder", () => {
    expect(pathToFolder(collections, folders, "c1", "f2")).toBe("Test API / Users / Admin");
  });

  it("does not hang on a cyclic parent chain", () => {
    const cyclic = [folder("a", "A", "c1", "b"), folder("b", "B", "c1", "a")];
    expect(pathToFolder(collections, cyclic, "c1", "a")).toContain("Test API");
  });
});
