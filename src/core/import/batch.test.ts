import { describe, expect, it } from "vitest";
import { batchTotals, parseBatch, type BatchFile } from "./batch";

const V21 = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

function collectionFile(name: string, requestNames: string[]): BatchFile {
  return {
    name: `${name}.postman_collection.json`,
    text: JSON.stringify({
      info: { name, schema: V21 },
      item: requestNames.map((request) => ({
        name: request,
        request: { method: "GET", url: `https://api.example.com/${request}` },
      })),
    }),
  };
}

function environmentFile(name: string, values: Record<string, string>): BatchFile {
  return {
    name: `${name}.postman_environment.json`,
    text: JSON.stringify({
      name,
      values: Object.entries(values).map(([key, value]) => ({ key, value, enabled: true })),
    }),
  };
}

const noExisting = { collections: [], environments: [] };

describe("parseBatch", () => {
  it("merges many collections into one importable result", () => {
    const outcome = parseBatch(
      [
        collectionFile("Bolsa", ["pedido", "estado"]),
        collectionFile("Pagamentos", ["faturas"]),
        collectionFile("Users API", ["list", "create", "delete"]),
      ],
      noExisting,
    );

    expect(outcome.failed).toBe(0);
    expect(outcome.merged.collections.map((c) => c.name)).toEqual([
      "Bolsa",
      "Pagamentos",
      "Users API",
    ]);
    expect(batchTotals(outcome)).toEqual({ collections: 3, environments: 0, requests: 6 });
  });

  it("takes collections and environments together", () => {
    const outcome = parseBatch(
      [
        collectionFile("Bolsa", ["pedido"]),
        environmentFile("Local", { baseUrl: "http://localhost:8087/api" }),
        environmentFile("Production", { baseUrl: "https://api.example.com" }),
      ],
      noExisting,
    );

    expect(batchTotals(outcome)).toEqual({ collections: 1, environments: 2, requests: 1 });
    expect(outcome.merged.environments.map((e) => e.name)).toEqual(["Local", "Production"]);
  });

  it("reports each file's format and counts for the preview", () => {
    const outcome = parseBatch(
      [collectionFile("Bolsa", ["pedido", "estado"]), environmentFile("Local", { a: "1" })],
      noExisting,
    );

    expect(outcome.entries[0]).toMatchObject({
      fileName: "Bolsa.postman_collection.json",
      format: "postman-collection",
      collections: 1,
      requests: 2,
      error: null,
    });
    expect(outcome.entries[1]).toMatchObject({
      format: "postman-environment",
      environments: 1,
    });
  });

  it("keeps going when one file is unreadable, and says which", () => {
    const outcome = parseBatch(
      [
        collectionFile("Good", ["a"]),
        { name: "broken.json", text: "{ this is not json" },
        collectionFile("AlsoGood", ["b"]),
      ],
      noExisting,
    );

    expect(outcome.failed).toBe(1);
    expect(outcome.merged.collections.map((c) => c.name)).toEqual(["Good", "AlsoGood"]);

    const bad = outcome.entries.find((e) => e.fileName === "broken.json");
    expect(bad?.error).not.toBeNull();
    expect(bad?.format).toBeNull();
  });

  it("counts requests nested in folders", () => {
    const nested: BatchFile = {
      name: "Nested.postman_collection.json",
      text: JSON.stringify({
        info: { name: "Nested", schema: V21 },
        item: [
          {
            name: "Folder",
            item: [
              { name: "one", request: { method: "GET", url: "https://a.dev/1" } },
              {
                name: "Inner",
                item: [{ name: "two", request: { method: "GET", url: "https://a.dev/2" } }],
              },
            ],
          },
          { name: "loose", request: { method: "GET", url: "https://a.dev/3" } },
        ],
      }),
    };

    expect(batchTotals(parseBatch([nested], noExisting)).requests).toBe(3);
  });

  it("flags a collection that already exists in the workspace", () => {
    const outcome = parseBatch([collectionFile("Bolsa", ["pedido"])], {
      collections: ["Bolsa"],
      environments: [],
    });

    expect(outcome.duplicates).toEqual([
      { kind: "collection", name: "Bolsa", against: "workspace" },
    ]);
  });

  it("flags an environment that already exists in the workspace", () => {
    const outcome = parseBatch([environmentFile("Local", { a: "1" })], {
      collections: [],
      environments: ["Local"],
    });

    expect(outcome.duplicates).toEqual([
      { kind: "environment", name: "Local", against: "workspace" },
    ]);
  });

  it("flags a batch that repeats a name within itself", () => {
    const outcome = parseBatch(
      [collectionFile("Bolsa", ["a"]), collectionFile("Bolsa", ["b"])],
      noExisting,
    );

    expect(outcome.duplicates).toEqual([{ kind: "collection", name: "Bolsa", against: "batch" }]);
    // Both are still imported: deciding what to do about it is not this layer's.
    expect(outcome.merged.collections).toHaveLength(2);
  });

  it("prefixes warnings with the file they came from", () => {
    const withScript: BatchFile = {
      name: "Scripted.postman_collection.json",
      text: JSON.stringify({
        info: { name: "Scripted", schema: V21 },
        item: [
          {
            name: "run",
            request: { method: "GET", url: "https://a.dev" },
            event: [{ listen: "test", script: { exec: ["pm.test('x', () => {})"] } }],
          },
        ],
      }),
    };

    const outcome = parseBatch([withScript], noExisting);
    expect(outcome.merged.warnings.length).toBeGreaterThan(0);
    for (const warning of outcome.merged.warnings) {
      expect(warning.scope.startsWith("Scripted.postman_collection.json")).toBe(true);
    }
  });

  it("returns an empty result for no files rather than throwing", () => {
    const outcome = parseBatch([], noExisting);
    expect(outcome.entries).toHaveLength(0);
    expect(batchTotals(outcome)).toEqual({ collections: 0, environments: 0, requests: 0 });
  });

  it("reports every file as failed when none can be read", () => {
    const outcome = parseBatch(
      [
        { name: "a.json", text: "nonsense" },
        { name: "b.json", text: "" },
      ],
      noExisting,
    );

    expect(outcome.failed).toBe(2);
    expect(outcome.merged.collections).toHaveLength(0);
  });
});
