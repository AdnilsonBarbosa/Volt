import { describe, expect, it } from "vitest";
import { allRequests, exportableVariables, type ExportRequest, type ExportTree } from "./index";
import { fogoFormat } from "./fogo";
import { postmanFormat } from "./postman";
import { curlFormat } from "./curl";
import { buildExportTree } from "./build";
import { parseImport } from "../import/detect";
import type { ImportedCollection, ImportedRequest } from "../import/types";
import type { Environment, SavedRequest, WorkspaceTree } from "../storage";
import { emptyAuth, type AuthConfig, type BodySpec, type KeyValue } from "../types";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const row = (key: string, value: string, enabled = true): KeyValue => ({
  id: `${key}-id`,
  key,
  value,
  enabled,
});

const noBody: BodySpec = { type: "none", raw: "", form: [] };

function request(patch: Partial<ExportRequest> = {}): ExportRequest {
  return {
    name: "List users",
    method: "GET",
    url: "https://api.example.com/users",
    params: [],
    headers: [],
    body: noBody,
    auth: emptyAuth(),
    ...patch,
  };
}

function tree(patch: Partial<ExportTree> = {}): ExportTree {
  return {
    name: "Test API",
    description: "",
    folders: [],
    requests: [request()],
    variables: [],
    ...patch,
  };
}

/** Every request in an imported collection, flattened. */
function importedRequests(collection: ImportedCollection): ImportedRequest[] {
  const out = [...collection.requests];
  const walk = (folders: ImportedCollection["folders"]) => {
    for (const folder of folders) {
      out.push(...folder.requests);
      walk(folder.folders);
    }
  };
  walk(collection.folders);
  return out;
}

// ---------------------------------------------------------------------------
// The shared tree
// ---------------------------------------------------------------------------

describe("export tree", () => {
  it("flattens requests keeping folder paths", () => {
    const full = tree({
      requests: [request({ name: "Root" })],
      folders: [
        {
          name: "Users",
          requests: [request({ name: "Create" })],
          folders: [{ name: "Admin", requests: [request({ name: "Ban" })], folders: [] }],
        },
      ],
    });

    expect(allRequests(full).map((entry) => [entry.path.join("/"), entry.request.name])).toEqual([
      ["", "Root"],
      ["Users", "Create"],
      ["Users/Admin", "Ban"],
    ]);
  });

  it("never exports a secret's value", () => {
    const full = tree({
      variables: [
        { name: "baseUrl", value: "https://api.example.com", enabled: true, secret: false },
        { name: "token", value: "super-secret", enabled: true, secret: true },
      ],
    });

    const variables = exportableVariables(full);
    expect(variables[0].value).toBe("https://api.example.com");
    expect(variables[1].value).toBe("");
    // The name survives, so the file still says what has to be filled in.
    expect(variables[1].name).toBe("token");
  });

  it("keeps a secret out of every rendered format", () => {
    const full = tree({
      variables: [{ name: "token", value: "super-secret", enabled: true, secret: true }],
    });

    for (const format of [fogoFormat, postmanFormat, curlFormat]) {
      expect(format.render(full)).not.toContain("super-secret");
    }
  });
});

// ---------------------------------------------------------------------------
// Fogo format — the round trip that matters most, because it is the backup
// ---------------------------------------------------------------------------

describe("fogo format", () => {
  it("round-trips a nested collection", () => {
    const full = tree({
      name: "Billing",
      description: "Invoices and payments",
      requests: [request({ name: "Health", url: "https://api.example.com/health" })],
      folders: [
        {
          name: "Invoices",
          requests: [
            request({
              name: "Create invoice",
              method: "POST",
              url: "{{baseUrl}}/invoices",
              headers: [row("Content-Type", "application/json")],
              params: [row("dryRun", "true", false)],
              body: { type: "json", raw: '{"amount": 10}', form: [] },
            }),
          ],
          folders: [
            { name: "Drafts", requests: [request({ name: "List drafts" })], folders: [] },
          ],
        },
      ],
    });

    const result = parseImport(fogoFormat.render(full));
    expect(result.format).toBe("fogo");

    const collection = result.collections[0];
    expect(collection.name).toBe("Billing");
    expect(collection.description).toBe("Invoices and payments");
    expect(collection.requests.map((r) => r.name)).toEqual(["Health"]);

    const invoices = collection.folders[0];
    expect(invoices.name).toBe("Invoices");
    expect(invoices.folders[0].name).toBe("Drafts");

    const created = invoices.requests[0];
    expect(created.method).toBe("POST");
    expect(created.url).toBe("{{baseUrl}}/invoices");
    expect(created.headers[0]).toMatchObject({ key: "Content-Type", value: "application/json" });
    expect(created.body).toMatchObject({ type: "json", raw: '{"amount": 10}' });
    // A parameter switched off stays off.
    expect(created.params[0]).toMatchObject({ key: "dryRun", enabled: false });
  });

  it("round-trips every body type", () => {
    const bodies: BodySpec[] = [
      { type: "none", raw: "", form: [] },
      { type: "json", raw: '{"a":1}', form: [] },
      { type: "text", raw: "plain", form: [] },
      { type: "urlencoded", raw: "", form: [row("grant_type", "password")] },
      { type: "form", raw: "", form: [row("field", "value")] },
    ];

    for (const body of bodies) {
      const result = parseImport(fogoFormat.render(tree({ requests: [request({ body })] })));
      const imported = result.collections[0].requests[0];
      expect(imported.body.type).toBe(body.type);
      expect(imported.body.raw).toBe(body.raw);
      expect(imported.body.form.map((f) => [f.key, f.value])).toEqual(
        body.form.map((f) => [f.key, f.value]),
      );
    }
  });

  it("round-trips every auth type", () => {
    const configs: AuthConfig[] = [
      { ...emptyAuth(), type: "none" },
      { ...emptyAuth(), type: "inherit" },
      { ...emptyAuth(), type: "basic", username: "ana", password: "hunter2" },
      { ...emptyAuth(), type: "bearer", token: "{{token}}" },
      {
        ...emptyAuth(),
        type: "apikey",
        apiKeyName: "X-API-Key",
        apiKeyValue: "{{apiKey}}",
        apiKeyLocation: "query",
      },
    ];

    for (const auth of configs) {
      const result = parseImport(fogoFormat.render(tree({ requests: [request({ auth })] })));
      expect(result.collections[0].requests[0].auth).toMatchObject({
        type: auth.type,
        username: auth.username,
        password: auth.password,
        token: auth.token,
        apiKeyName: auth.apiKeyName,
        apiKeyValue: auth.apiKeyValue,
        apiKeyLocation: auth.apiKeyLocation,
      });
    }
  });

  it("brings variables back as an environment and says which secrets are missing", () => {
    const full = tree({
      variables: [
        { name: "baseUrl", value: "https://api.example.com", enabled: true, secret: false },
        { name: "token", value: "super-secret", enabled: true, secret: true },
        { name: "legacy", value: "x", enabled: false, secret: false },
      ],
    });

    const result = parseImport(fogoFormat.render(full));
    const environment = result.environments[0];

    expect(environment.name).toBe("Test API");
    expect(environment.variables.map((v) => v.name)).toEqual(["baseUrl", "token", "legacy"]);
    expect(environment.variables[1]).toMatchObject({ secret: true, value: "" });
    expect(environment.variables[2].enabled).toBe(false);

    expect(result.warnings.some((w) => w.message.includes("token"))).toBe(true);
  });

  it("reads a file from a newer format version, and says so", () => {
    const parsed = JSON.parse(fogoFormat.render(tree())) as Record<string, unknown>;
    parsed.version = 99;

    const result = parseImport(JSON.stringify(parsed));
    expect(result.collections[0].requests).toHaveLength(1);
    expect(result.warnings.some((w) => w.message.includes("newer version"))).toBe(true);
  });

  it("survives a hand-edited file with missing fields", () => {
    const text = JSON.stringify({
      format: "fogo.collection",
      version: 1,
      collection: {
        requests: [{ name: "Broken" }, "not an object", { method: "FLY", url: "x" }],
      },
    });

    const result = parseImport(text);
    const requests = result.collections[0].requests;

    expect(requests.map((r) => r.name)).toEqual(["Broken", "Untitled"]);
    expect(requests[0].method).toBe("GET");
    expect(requests[1].method).toBe("GET");
    expect(result.warnings.some((w) => w.message.includes("FLY"))).toBe(true);
  });

  it("round-trips assertions and captures", () => {
    const full = tree({
      requests: [
        request({
          tests: {
            assertions: [
              {
                id: "a1",
                enabled: true,
                source: "json",
                path: "data.id",
                operator: "equals",
                expected: "7",
              },
              {
                id: "a2",
                enabled: false,
                source: "duration",
                path: "",
                operator: "lessThan",
                expected: "500",
              },
            ],
            captures: [
              {
                id: "c1",
                enabled: true,
                source: "json",
                path: "token",
                variable: "token",
                secret: true,
              },
            ],
          },
        }),
      ],
    });

    const imported = parseImport(fogoFormat.render(full)).collections[0].requests[0];

    expect(imported.tests?.assertions).toHaveLength(2);
    expect(imported.tests?.assertions[0]).toMatchObject({
      source: "json",
      path: "data.id",
      operator: "equals",
      expected: "7",
    });
    // A rule that was switched off stays switched off.
    expect(imported.tests?.assertions[1].enabled).toBe(false);
    expect(imported.tests?.captures[0]).toMatchObject({
      source: "json",
      path: "token",
      variable: "token",
      secret: true,
    });
  });

  it("drops a test rule it cannot understand, and says so", () => {
    const parsed = JSON.parse(fogoFormat.render(tree())) as {
      collection: { requests: Record<string, unknown>[] };
    };
    parsed.collection.requests[0].tests = {
      assertions: [{ id: "a1", source: "psychic", operator: "equals", expected: "7" }],
      captures: [{ id: "c1", source: "json", path: "a", variable: "" }],
    };

    const result = parseImport(JSON.stringify(parsed));
    const imported = result.collections[0].requests[0];

    expect(imported.tests?.assertions).toHaveLength(0);
    expect(imported.tests?.captures).toHaveLength(0);
    expect(result.warnings.some((w) => w.message.includes("2 test rules"))).toBe(true);
  });

  it("writes no tests key for a request that has none", () => {
    const rendered = JSON.parse(fogoFormat.render(tree())) as {
      collection: { requests: Record<string, unknown>[] };
    };
    expect("tests" in rendered.collection.requests[0]).toBe(false);
  });

  it("is not mistaken for a Postman collection, nor the reverse", () => {
    expect(parseImport(fogoFormat.render(tree())).format).toBe("fogo");
    expect(parseImport(postmanFormat.render(tree())).format).toBe("postman-collection");
  });
});

// ---------------------------------------------------------------------------
// Postman format
// ---------------------------------------------------------------------------

describe("postman format", () => {
  it("writes a v2.1 collection our own importer reads back", () => {
    const full = tree({
      name: "Billing",
      requests: [request({ name: "Health" })],
      folders: [
        {
          name: "Invoices",
          requests: [
            request({
              name: "Create",
              method: "POST",
              url: "https://api.example.com/invoices",
              headers: [row("Accept", "application/json")],
              body: { type: "json", raw: '{"amount":10}', form: [] },
            }),
          ],
          folders: [],
        },
      ],
    });

    const rendered = JSON.parse(postmanFormat.render(full)) as {
      info: { schema: string };
    };
    expect(rendered.info.schema).toContain("v2.1.0");

    const result = parseImport(postmanFormat.render(full));
    expect(result.format).toBe("postman-collection");

    const collection = result.collections[0];
    expect(collection.name).toBe("Billing");
    expect(collection.requests.map((r) => r.name)).toEqual(["Health"]);

    const created = collection.folders[0].requests[0];
    expect(created.method).toBe("POST");
    expect(created.url).toBe("https://api.example.com/invoices");
    expect(created.body).toMatchObject({ type: "json", raw: '{"amount":10}' });
  });

  it("carries query parameters, including disabled ones", () => {
    const full = tree({
      requests: [
        request({
          params: [row("page", "1"), row("debug", "true", false)],
        }),
      ],
    });

    const imported = parseImport(postmanFormat.render(full)).collections[0].requests[0];
    expect(imported.params.map((p) => [p.key, p.value, p.enabled])).toEqual([
      ["page", "1", true],
      ["debug", "true", false],
    ]);
    // The base URL keeps its own shape; the params live in the table.
    expect(imported.url).toBe("https://api.example.com/users");
  });

  it("round-trips basic, bearer and api key auth", () => {
    const configs: AuthConfig[] = [
      { ...emptyAuth(), type: "basic", username: "ana", password: "hunter2" },
      { ...emptyAuth(), type: "bearer", token: "{{token}}" },
      {
        ...emptyAuth(),
        type: "apikey",
        apiKeyName: "X-API-Key",
        apiKeyValue: "{{apiKey}}",
        apiKeyLocation: "header",
      },
    ];

    for (const auth of configs) {
      const imported = parseImport(postmanFormat.render(tree({ requests: [request({ auth })] })))
        .collections[0].requests[0];
      expect(imported.auth.type).toBe(auth.type);
    }
  });

  it("marks a request without auth as noauth, so nothing is inherited on re-import", () => {
    const rendered = JSON.parse(postmanFormat.render(tree())) as {
      item: { request: { auth: { type: string } } }[];
    };
    expect(rendered.item[0].request.auth.type).toBe("noauth");
  });

  it("keeps form and urlencoded bodies in their own modes", () => {
    const urlencoded = JSON.parse(
      postmanFormat.render(
        tree({
          requests: [
            request({ body: { type: "urlencoded", raw: "", form: [row("a", "1")] } }),
          ],
        }),
      ),
    ) as { item: { request: { body: { mode: string } } }[] };
    expect(urlencoded.item[0].request.body.mode).toBe("urlencoded");

    const form = JSON.parse(
      postmanFormat.render(
        tree({ requests: [request({ body: { type: "form", raw: "", form: [row("a", "1")] } })] }),
      ),
    ) as { item: { request: { body: { mode: string } } }[] };
    expect(form.item[0].request.body.mode).toBe("formdata");
  });
});

// ---------------------------------------------------------------------------
// cURL format
// ---------------------------------------------------------------------------

describe("curl format", () => {
  it("writes one command per request, and our own importer reads it back", () => {
    const full = tree({
      requests: [request({ name: "Health" })],
      folders: [
        {
          name: "Users",
          requests: [
            request({
              name: "Create",
              method: "POST",
              body: { type: "json", raw: '{"name":"Ana"}', form: [] },
            }),
          ],
          folders: [],
        },
      ],
    });

    const script = curlFormat.render(full);
    expect(script.startsWith("#!/usr/bin/env bash")).toBe(true);
    expect(script).toContain("# Users / Create");

    // Each command has to stand on its own.
    const commands = script.split("\n").filter((line) => line.startsWith("curl"));
    expect(commands).toHaveLength(2);

    const imported = parseImport(script.slice(script.indexOf("curl")));
    expect(imported.format).toBe("curl");
  });

  it("replaces a literal credential with a placeholder, and says it did", () => {
    const script = curlFormat.render(
      tree({
        requests: [
          request({
            headers: [row("Authorization", "Bearer super-secret")],
            auth: { ...emptyAuth(), type: "bearer", token: "another-secret" },
          }),
        ],
      }),
    );

    expect(script).not.toContain("super-secret");
    expect(script).not.toContain("another-secret");
    expect(script).toContain("YOUR_AUTHORIZATION");
    expect(script).toContain("were replaced");
  });

  it("says nothing about placeholders when there was nothing to replace", () => {
    expect(curlFormat.render(tree())).not.toContain("were replaced");
  });

  it("keeps variables unresolved and lists what has to be set", () => {
    const full = tree({
      requests: [request({ url: "{{baseUrl}}/users" })],
      variables: [
        { name: "baseUrl", value: "https://api.example.com", enabled: true, secret: false },
        { name: "token", value: "super-secret", enabled: true, secret: true },
      ],
    });

    const script = curlFormat.render(full);
    expect(script).toContain("{{baseUrl}}/users");
    expect(script).toContain("#   baseUrl=https://api.example.com");
    // Named, but never valued.
    expect(script).toContain("#   token=<value>");
    expect(script).not.toContain("super-secret");
  });
});

// ---------------------------------------------------------------------------
// Building the tree from stored rows
// ---------------------------------------------------------------------------

describe("buildExportTree", () => {
  const workspaceTree: WorkspaceTree = {
    collections: [
      {
        id: "c1",
        workspaceId: "ws",
        name: "Billing",
        description: "Invoices",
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
        name: "Invoices",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      },
      {
        id: "f2",
        collectionId: "c1",
        parentFolderId: "f1",
        name: "Drafts",
        sortOrder: 0,
        createdAt: 0,
        updatedAt: 0,
      },
    ],
    requests: [
      { id: "r2", collectionId: "c1", folderId: null, name: "Second", method: "GET", url: "/b", sortOrder: 1 },
      { id: "r1", collectionId: "c1", folderId: null, name: "First", method: "GET", url: "/a", sortOrder: 0 },
      { id: "r3", collectionId: "c1", folderId: "f1", name: "Create", method: "POST", url: "/i", sortOrder: 0 },
      { id: "r4", collectionId: "c1", folderId: "f2", name: "Draft", method: "GET", url: "/d", sortOrder: 0 },
      { id: "r5", collectionId: "c2", folderId: null, name: "Elsewhere", method: "GET", url: "/e", sortOrder: 0 },
    ],
  };

  const saved = (id: string, name: string): SavedRequest => ({
    id,
    collectionId: "c1",
    folderId: null,
    name,
    method: "GET",
    url: `https://api.example.com/${name}`,
    params: [],
    headers: [],
    body: noBody,
    settings: { timeoutMs: 30000, followRedirects: true },
    auth: emptyAuth(),
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
  });

  const loaded: Record<string, SavedRequest> = {
    r1: saved("r1", "First"),
    r2: saved("r2", "Second"),
    r3: saved("r3", "Create"),
    r4: saved("r4", "Draft"),
    r5: saved("r5", "Elsewhere"),
  };

  it("builds only the chosen collection, in sort order", () => {
    const built = buildExportTree(workspaceTree, "c1", loaded, null);
    expect(built).not.toBeNull();
    expect(built?.name).toBe("Billing");
    expect(built?.description).toBe("Invoices");
    expect(built?.requests.map((r) => r.name)).toEqual(["First", "Second"]);
    expect(built?.folders[0].name).toBe("Invoices");
    expect(built?.folders[0].requests.map((r) => r.name)).toEqual(["Create"]);
    expect(built?.folders[0].folders[0].requests.map((r) => r.name)).toEqual(["Draft"]);

    // Nothing from the other collection leaks in.
    expect(allRequests(built!).map((entry) => entry.request.name)).not.toContain("Elsewhere");
  });

  it("skips a request that could not be loaded rather than failing the export", () => {
    const partial = { ...loaded };
    delete partial.r2;

    const built = buildExportTree(workspaceTree, "c1", partial, null);
    expect(built?.requests.map((r) => r.name)).toEqual(["First"]);
  });

  it("returns null when the collection has gone", () => {
    expect(buildExportTree(workspaceTree, "missing", loaded, null)).toBeNull();
  });

  it("carries the active environment's variables, secrets blanked", () => {
    const environment: Environment = {
      id: "e1",
      workspaceId: "ws",
      name: "Local",
      sortOrder: 0,
      createdAt: 0,
      updatedAt: 0,
      variables: [
        {
          id: "v1",
          name: "baseUrl",
          value: "http://localhost:3000",
          secret: false,
          enabled: true,
          sortOrder: 0,
        },
        { id: "v2", name: "token", value: "", secret: true, enabled: true, sortOrder: 1 },
      ],
    };

    const built = buildExportTree(workspaceTree, "c1", loaded, environment);
    expect(built?.variables.map((v) => v.name)).toEqual(["baseUrl", "token"]);
    expect(built?.variables[1].secret).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Everything together
// ---------------------------------------------------------------------------

describe("full round trip", () => {
  it("keeps the same requests through fogo and postman", () => {
    const full = tree({
      requests: [request({ name: "A" }), request({ name: "B", method: "DELETE" })],
      folders: [
        {
          name: "Nested",
          requests: [request({ name: "C", method: "PUT" })],
          folders: [{ name: "Deeper", requests: [request({ name: "D" })], folders: [] }],
        },
      ],
    });

    for (const format of [fogoFormat, postmanFormat]) {
      const collection = parseImport(format.render(full)).collections[0];
      const names = importedRequests(collection)
        .map((r) => r.name)
        .sort();
      expect(names).toEqual(["A", "B", "C", "D"]);
    }
  });
});
