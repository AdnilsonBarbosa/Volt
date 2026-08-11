import { describe, expect, it } from "vitest";
import { collectRequests, targetName, toRunItems } from "./collect";
import { evaluate, summarise, type Assertion, type RunRecord } from "./types";
import type { WorkspaceTree } from "../storage";
import type { HttpResult } from "../types";

function tree(): WorkspaceTree {
  return {
    collections: [
      {
        id: "c1",
        workspaceId: "ws",
        name: "Test API",
        description: "",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        id: "c2",
        workspaceId: "ws",
        name: "Other",
        description: "",
        sortOrder: 1,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    folders: [
      {
        id: "f1",
        collectionId: "c1",
        parentFolderId: null,
        name: "Users",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        id: "f2",
        collectionId: "c1",
        parentFolderId: "f1",
        name: "Admin",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    requests: [
      req("r-root2", "c1", null, "Second root", 1),
      req("r-root1", "c1", null, "First root", 0),
      req("r-users", "c1", "f1", "List users", 0),
      req("r-admin", "c1", "f2", "Promote", 0),
      req("r-other", "c2", null, "Elsewhere", 0),
    ],
  };
}

function req(
  id: string,
  collectionId: string,
  folderId: string | null,
  name: string,
  sortOrder: number,
) {
  return {
    id,
    collectionId,
    folderId,
    name,
    method: "GET" as const,
    url: `https://a.dev/${id}`,
    sortOrder,
  };
}

function result(overrides: Partial<HttpResult> = {}): HttpResult {
  return {
    requestId: "r",
    status: 200,
    statusText: "OK",
    httpVersion: "HTTP/1.1",
    headers: [],
    body: "",
    bodyBytes: 0,
    truncated: false,
    durationMs: 10,
    contentType: null,
    finalUrl: "https://a.dev",
    error: null,
    ...overrides,
  };
}

describe("choosing what to run", () => {
  it("covers a whole collection", () => {
    const ids = collectRequests(tree(), { kind: "collection", id: "c1" }).map((r) => r.id);
    expect(ids).toHaveLength(4);
    expect(ids).not.toContain("r-other");
  });

  it("runs a collection's own requests before its folders", () => {
    // A collection that creates then reads only works in tree order.
    const ids = collectRequests(tree(), { kind: "collection", id: "c1" }).map((r) => r.id);
    expect(ids).toEqual(["r-root1", "r-root2", "r-users", "r-admin"]);
  });

  it("honours the stored order rather than insertion order", () => {
    const ids = collectRequests(tree(), { kind: "collection", id: "c1" }).map((r) => r.id);
    expect(ids.indexOf("r-root1")).toBeLessThan(ids.indexOf("r-root2"));
  });

  it("covers a folder and its subfolders", () => {
    const ids = collectRequests(tree(), { kind: "folder", id: "f1" }).map((r) => r.id);
    expect(ids).toEqual(["r-users", "r-admin"]);
  });

  it("covers only the subtree when a nested folder is chosen", () => {
    const ids = collectRequests(tree(), { kind: "folder", id: "f2" }).map((r) => r.id);
    expect(ids).toEqual(["r-admin"]);
  });

  it("returns nothing for a target that no longer exists", () => {
    expect(collectRequests(tree(), { kind: "collection", id: "gone" })).toEqual([]);
    expect(collectRequests(tree(), { kind: "folder", id: "gone" })).toEqual([]);
  });

  it("returns nothing for an empty collection", () => {
    const empty = tree();
    empty.requests = [];
    expect(collectRequests(empty, { kind: "collection", id: "c1" })).toEqual([]);
  });

  it("does not hang on a cyclic folder chain", () => {
    const cyclic = tree();
    cyclic.folders = [
      { ...cyclic.folders[0], parentFolderId: "f2" },
      { ...cyclic.folders[1], parentFolderId: "f1" },
    ];
    // A malformed tree must terminate rather than recurse forever.
    expect(() => collectRequests(cyclic, { kind: "folder", id: "f1" })).not.toThrow();
  });
});

describe("labelling results", () => {
  it("names the path a request sits at", () => {
    const data = tree();
    const items = toRunItems(data, collectRequests(data, { kind: "collection", id: "c1" }));

    expect(items.find((i) => i.id === "r-root1")?.path).toBe("Test API");
    expect(items.find((i) => i.id === "r-users")?.path).toBe("Test API / Users");
    expect(items.find((i) => i.id === "r-admin")?.path).toBe("Test API / Users / Admin");
  });

  it("names the run after its target", () => {
    expect(targetName(tree(), { kind: "collection", id: "c1" })).toBe("Test API");
    expect(targetName(tree(), { kind: "folder", id: "f1" })).toBe("Users");
  });

  it("does not hang on a cyclic path", () => {
    const cyclic = tree();
    cyclic.folders = [
      { ...cyclic.folders[0], parentFolderId: "f2" },
      { ...cyclic.folders[1], parentFolderId: "f1" },
    ];
    expect(() => toRunItems(cyclic, cyclic.requests)).not.toThrow();
  });
});

describe("deciding pass or fail", () => {
  it("passes a 2xx", () => {
    expect(evaluate(result({ status: 200 }), [])).toBe("passed");
    expect(evaluate(result({ status: 204 }), [])).toBe("passed");
  });

  it("passes a 3xx, which is a valid answer", () => {
    expect(evaluate(result({ status: 302 }), [])).toBe("passed");
  });

  it("fails a 4xx and a 5xx", () => {
    expect(evaluate(result({ status: 404 }), [])).toBe("failed");
    expect(evaluate(result({ status: 500 }), [])).toBe("failed");
  });

  it("fails a request that never reached the server", () => {
    const failed = result({
      status: null,
      error: { kind: "dns", message: "Unable to resolve the host name.", hint: null },
    });
    expect(evaluate(failed, [])).toBe("failed");
  });

  it("lets assertions override the status", () => {
    // A 500 the author expected is a pass; a 200 with the wrong body is not.
    const expected500: Assertion[] = [{ name: "is 500", passed: true }];
    expect(evaluate(result({ status: 500 }), expected500)).toBe("passed");

    const wrongBody: Assertion[] = [{ name: "has id", passed: false }];
    expect(evaluate(result({ status: 200 }), wrongBody)).toBe("failed");
  });

  it("fails when any assertion fails", () => {
    const mixed: Assertion[] = [
      { name: "a", passed: true },
      { name: "b", passed: false },
    ];
    expect(evaluate(result(), mixed)).toBe("failed");
  });
});

describe("summarising a run", () => {
  const record = (outcome: RunRecord["outcome"]): RunRecord => ({
    item: { id: "r", name: "R", path: "P", request: null as never },
    outcome,
    status: 200,
    durationMs: 5,
    error: null,
    assertions: [],
  });

  it("counts each outcome", () => {
    const summary = summarise(
      [record("passed"), record("passed"), record("failed"), record("skipped")],
      1234,
    );
    expect(summary).toEqual({
      total: 4,
      passed: 2,
      failed: 1,
      skipped: 1,
      durationMs: 1234,
    });
  });

  it("handles an empty run", () => {
    expect(summarise([], 0).total).toBe(0);
  });
});
