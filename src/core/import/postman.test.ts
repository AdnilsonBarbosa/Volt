import { describe, expect, it } from "vitest";
import { postmanCollectionImporter, postmanEnvironmentImporter, readUrl } from "./postman";
import { countResult, ImportError, type DetectInput } from "./types";

const V21 = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";
const V20 = "https://schema.getpostman.com/json/collection/v2.0.0/collection.json";

function input(json: unknown): DetectInput {
  return { text: JSON.stringify(json), json };
}

/** Minimal but realistic v2.1 collection. */
function collection(items: unknown[], extra: Record<string, unknown> = {}) {
  return {
    info: { name: "Test API", schema: V21 },
    item: items,
    ...extra,
  };
}

function request(name: string, body: Record<string, unknown>) {
  return { name, request: body };
}

const parse = (json: unknown) => postmanCollectionImporter.parse(input(json));

describe("readUrl", () => {
  it("reads a plain string URL", () => {
    expect(readUrl("https://a.dev/users")).toEqual({
      url: "https://a.dev/users",
      params: [],
    });
  });

  it("prefers the raw form when present", () => {
    const result = readUrl({
      raw: "https://a.dev/users?page=2",
      host: ["a", "dev"],
      path: ["users"],
    });
    expect(result.url).toBe("https://a.dev/users");
  });

  it("rebuilds a URL from its parts when raw is missing", () => {
    const result = readUrl({
      protocol: "https",
      host: ["api", "example", "com"],
      path: ["v1", "users"],
    });
    expect(result.url).toBe("https://api.example.com/v1/users");
  });

  it("includes a port", () => {
    const result = readUrl({ protocol: "http", host: ["localhost"], port: "8080", path: ["x"] });
    expect(result.url).toBe("http://localhost:8080/x");
  });

  it("takes the enabled flags from the structured query", () => {
    const result = readUrl({
      raw: "https://a.dev/s?q=volt&draft=1",
      query: [
        { key: "q", value: "volt" },
        { key: "draft", value: "1", disabled: true },
      ],
    });
    expect(result.params.map((p) => [p.key, p.enabled])).toEqual([
      ["q", true],
      ["draft", false],
    ]);
  });

  it("keeps Postman variables in the URL", () => {
    expect(readUrl("{{baseUrl}}/users").url).toBe("{{baseUrl}}/users");
  });

  it("survives a missing URL", () => {
    expect(readUrl(undefined)).toEqual({ url: "", params: [] });
  });
});

describe("collections", () => {
  it("imports a simple request", () => {
    const result = parse(
      collection([
        request("List users", {
          method: "GET",
          url: "{{baseUrl}}/users",
          header: [{ key: "Accept", value: "application/json" }],
        }),
      ]),
    );

    expect(result.collections).toHaveLength(1);
    expect(result.collections[0].name).toBe("Test API");

    const imported = result.collections[0].requests[0];
    expect(imported.name).toBe("List users");
    expect(imported.method).toBe("GET");
    expect(imported.url).toBe("{{baseUrl}}/users");
    expect(imported.headers[0]).toMatchObject({ key: "Accept", value: "application/json" });
  });

  it("accepts a v2.0 schema", () => {
    const result = parse({
      info: { name: "Old", schema: V20 },
      item: [request("Ping", { method: "GET", url: "https://a.dev/ping" })],
    });
    expect(result.collections[0].requests).toHaveLength(1);
    expect(result.warnings).toHaveLength(0);
  });

  it("warns about an unfamiliar schema but still imports", () => {
    const result = parse({
      info: { name: "Ancient", schema: "https://schema.getpostman.com/json/collection/v1.0.0/x" },
      item: [request("Ping", { method: "GET", url: "https://a.dev/ping" })],
    });
    expect(result.warnings.some((w) => w.message.includes("v2.0"))).toBe(true);
    expect(result.collections[0].requests).toHaveLength(1);
  });

  it("preserves nested folder hierarchy", () => {
    const result = parse(
      collection([
        {
          name: "Users",
          item: [
            request("List", { method: "GET", url: "https://a.dev/users" }),
            {
              name: "Admin",
              item: [request("Promote", { method: "POST", url: "https://a.dev/promote" })],
            },
          ],
        },
        request("Ping", { method: "GET", url: "https://a.dev/ping" }),
      ]),
    );

    const imported = result.collections[0];
    expect(imported.requests).toHaveLength(1);
    expect(imported.folders).toHaveLength(1);

    const users = imported.folders[0];
    expect(users.name).toBe("Users");
    expect(users.requests).toHaveLength(1);
    expect(users.folders[0].name).toBe("Admin");
    expect(users.folders[0].requests[0].name).toBe("Promote");

    expect(countResult(result)).toMatchObject({
      collections: 1,
      folders: 2,
      requests: 3,
    });
  });

  it("keeps disabled headers with their flag", () => {
    const result = parse(
      collection([
        request("X", {
          method: "GET",
          url: "https://a.dev",
          header: [
            { key: "A", value: "1" },
            { key: "B", value: "2", disabled: true },
          ],
        }),
      ]),
    );
    const headers = result.collections[0].requests[0].headers;
    expect(headers.map((h) => h.enabled)).toEqual([true, false]);
  });

  it("imports a request description", () => {
    const result = parse(
      collection([
        request("X", {
          method: "GET",
          url: "https://a.dev",
          description: "Returns every user.",
        }),
      ]),
    );
    expect(result.collections[0].requests[0].description).toBe("Returns every user.");
  });

  it("reads a description given as an object", () => {
    const result = parse(
      collection([
        request("X", {
          method: "GET",
          url: "https://a.dev",
          description: { content: "Detailed text", type: "text/markdown" },
        }),
      ]),
    );
    expect(result.collections[0].requests[0].description).toBe("Detailed text");
  });

  it("falls back to GET for an unknown method", () => {
    const result = parse(
      collection([request("X", { method: "PROPFIND", url: "https://a.dev" })]),
    );
    expect(result.collections[0].requests[0].method).toBe("GET");
  });
});

describe("bodies", () => {
  const withBody = (body: unknown) =>
    parse(collection([request("X", { method: "POST", url: "https://a.dev", body })]))
      .collections[0].requests[0].body;

  it("imports a raw JSON body", () => {
    const body = withBody({
      mode: "raw",
      raw: '{"name":"volt"}',
      options: { raw: { language: "json" } },
    });
    expect(body.type).toBe("json");
    expect(body.raw).toBe('{"name":"volt"}');
  });

  it("detects JSON without the language hint", () => {
    expect(withBody({ mode: "raw", raw: '{"a":1}' }).type).toBe("json");
  });

  it("keeps non-JSON raw text as text", () => {
    expect(withBody({ mode: "raw", raw: "plain text" }).type).toBe("text");
  });

  it("imports a urlencoded body", () => {
    const body = withBody({
      mode: "urlencoded",
      urlencoded: [
        { key: "a", value: "1" },
        { key: "b", value: "2", disabled: true },
      ],
    });
    expect(body.type).toBe("urlencoded");
    expect(body.form.map((f) => f.enabled)).toEqual([true, false]);
  });

  it("imports a file field with its path", () => {
    const result = parse(
      collection([
        request("X", {
          method: "POST",
          url: "https://a.dev",
          body: {
            mode: "formdata",
            formdata: [
              { key: "name", value: "volt", type: "text" },
              { key: "avatar", type: "file", src: "/tmp/a.png" },
            ],
          },
        }),
      ]),
    );

    const body = result.collections[0].requests[0].body;
    expect(body.type).toBe("form");
    expect(body.form).toHaveLength(2);
    expect(body.form[0]).toMatchObject({ key: "name", value: "volt" });
    // Postman keeps a file's path under `src`, not `value`.
    expect(body.form[1]).toMatchObject({
      key: "avatar",
      value: "/tmp/a.png",
      kind: "file",
    });
  });

  it("keeps only the first of several attached files, and says so", () => {
    const result = parse(
      collection([
        request("X", {
          method: "POST",
          url: "https://a.dev",
          body: {
            mode: "formdata",
            formdata: [{ key: "photos", type: "file", src: ["/tmp/a.png", "/tmp/b.png"] }],
          },
        }),
      ]),
    );

    const body = result.collections[0].requests[0].body;
    expect(body.form[0]).toMatchObject({ value: "/tmp/a.png", kind: "file" });
    expect(result.warnings.some((w) => w.message.includes("only the first"))).toBe(true);
  });

  it("warns about a binary body", () => {
    const result = parse(
      collection([
        request("X", { method: "POST", url: "https://a.dev", body: { mode: "file", file: {} } }),
      ]),
    );
    expect(result.warnings.some((w) => w.message.includes("binary file body"))).toBe(true);
  });

  it("treats a missing body as none", () => {
    expect(withBody(undefined).type).toBe("none");
  });
});

describe("authorization", () => {
  const withAuth = (auth: unknown) =>
    parse(collection([request("X", { method: "GET", url: "https://a.dev", auth })]))
      .collections[0].requests[0].auth;

  it("imports basic auth", () => {
    const auth = withAuth({
      type: "basic",
      basic: [
        { key: "username", value: "volt" },
        { key: "password", value: "s3cret" },
      ],
    });
    expect(auth).toMatchObject({ type: "basic", username: "volt", password: "s3cret" });
  });

  it("imports bearer auth", () => {
    const auth = withAuth({ type: "bearer", bearer: [{ key: "token", value: "{{token}}" }] });
    expect(auth).toMatchObject({ type: "bearer", token: "{{token}}" });
  });

  it("imports an api key in a header", () => {
    const auth = withAuth({
      type: "apikey",
      apikey: [
        { key: "key", value: "X-API-Key" },
        { key: "value", value: "{{apiKey}}" },
        { key: "in", value: "header" },
      ],
    });
    expect(auth).toMatchObject({
      type: "apikey",
      apiKeyName: "X-API-Key",
      apiKeyValue: "{{apiKey}}",
      apiKeyLocation: "header",
    });
  });

  it("imports an api key in the query string", () => {
    const auth = withAuth({
      type: "apikey",
      apikey: [
        { key: "key", value: "api_key" },
        { key: "in", value: "query" },
      ],
    });
    expect(auth.apiKeyLocation).toBe("query");
  });

  it("carries an OAuth access token over as a bearer token, with a warning", () => {
    const result = parse(
      collection([
        request("X", {
          method: "GET",
          url: "https://a.dev",
          auth: { type: "oauth2", oauth2: [{ key: "accessToken", value: "abc" }] },
        }),
      ]),
    );
    expect(result.collections[0].requests[0].auth).toMatchObject({
      type: "bearer",
      token: "abc",
    });
    expect(result.warnings.some((w) => w.message.includes("OAuth"))).toBe(true);
  });

  it("warns about an auth type it cannot represent", () => {
    const result = parse(
      collection([
        request("X", { method: "GET", url: "https://a.dev", auth: { type: "awsv4" } }),
      ]),
    );
    expect(result.warnings.some((w) => w.message.includes("awsv4"))).toBe(true);
    expect(result.collections[0].requests[0].auth.type).toBe("none");
  });

  it("applies collection-level auth to requests that set none", () => {
    const result = parse(
      collection(
        [
          request("Inherits", { method: "GET", url: "https://a.dev/a" }),
          request("Own", {
            method: "GET",
            url: "https://a.dev/b",
            auth: { type: "bearer", bearer: [{ key: "token", value: "own" }] },
          }),
        ],
        { auth: { type: "bearer", bearer: [{ key: "token", value: "collection" }] } },
      ),
    );

    const [inherits, own] = result.collections[0].requests;
    expect(inherits.auth.token).toBe("collection");
    // A request that set its own credentials must keep them.
    expect(own.auth.token).toBe("own");
  });

  it("does not force collection auth onto a request that opted out", () => {
    // Postman's `noauth` means "send nothing", and honouring it is what keeps
    // an imported request from presenting a token an endpoint rejects.
    const result = parse(
      collection(
        [
          request("Public", {
            method: "GET",
            url: "https://a.dev/public",
            auth: { type: "noauth" },
          }),
          request("Private", { method: "GET", url: "https://a.dev/private" }),
        ],
        { auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}" }] } },
      ),
    );

    const [publicRequest, privateRequest] = result.collections[0].requests;
    expect(publicRequest.auth.type).toBe("none");
    expect(privateRequest.auth.type).toBe("bearer");
  });

  it("honours noauth inside a nested folder", () => {
    const result = parse(
      collection(
        [
          {
            name: "Open",
            item: [
              request("Health", {
                method: "GET",
                url: "https://a.dev/health",
                auth: { type: "noauth" },
              }),
            ],
          },
        ],
        { auth: { type: "bearer", bearer: [{ key: "token", value: "abc" }] } },
      ),
    );
    expect(result.collections[0].folders[0].requests[0].auth.type).toBe("none");
  });

  it("does not inherit auth over an unsupported scheme the request chose", () => {
    // The request made an explicit choice; silently swapping in the
    // collection's bearer token would send credentials it never asked for.
    const result = parse(
      collection([request("Signed", { method: "GET", url: "https://a.dev", auth: { type: "awsv4" } })], {
        auth: { type: "bearer", bearer: [{ key: "token", value: "abc" }] },
      }),
    );
    expect(result.collections[0].requests[0].auth.type).toBe("none");
  });

  it("still adds nothing when the collection has no auth", () => {
    const result = parse(
      collection([request("R", { method: "GET", url: "https://a.dev" })]),
    );
    expect(result.collections[0].requests[0].auth.type).toBe("none");
  });

  it("applies collection auth inside nested folders too", () => {
    const result = parse(
      collection(
        [{ name: "Users", item: [request("List", { method: "GET", url: "https://a.dev" })] }],
        { auth: { type: "bearer", bearer: [{ key: "token", value: "collection" }] } },
      ),
    );
    expect(result.collections[0].folders[0].requests[0].auth.token).toBe("collection");
  });
});

describe("scripts and variables", () => {
  it("warns that a test script was not imported", () => {
    const result = parse(
      collection([
        {
          name: "X",
          request: { method: "GET", url: "https://a.dev" },
          event: [
            { listen: "test", script: { exec: ["pm.test('ok', () => {});"] } },
          ],
        },
      ]),
    );
    expect(result.warnings.some((w) => w.message.includes("test script"))).toBe(true);
  });

  it("ignores an empty script block", () => {
    const result = parse(
      collection([
        {
          name: "X",
          request: { method: "GET", url: "https://a.dev" },
          event: [{ listen: "prerequest", script: { exec: [""] } }],
        },
      ]),
    );
    expect(result.warnings).toHaveLength(0);
  });

  /**
   * Onto the collection, not into an environment.
   *
   * Postman applies a collection's variables whatever environment is selected,
   * including none. Importing them into an environment meant the collection
   * arrived with every `{{...}}` missing until the user found and selected an
   * environment they had never asked for.
   */
  it("puts collection variables on the collection, where they need no selecting", () => {
    const result = parse(
      collection([request("X", { method: "GET", url: "{{baseUrl}}" })], {
        variable: [
          { key: "baseUrl", value: "https://a.dev" },
          { key: "apiKey", value: "k-123" },
        ],
      }),
    );

    expect(result.environments).toHaveLength(0);

    const variables = result.collections[0].variables ?? [];
    expect(variables.map((v) => v.name)).toEqual(["baseUrl", "apiKey"]);
    // A name that looks like a credential is suggested as secret.
    expect(variables[0].secret).toBe(false);
    expect(variables[1].secret).toBe(true);
  });
});

describe("detection and errors", () => {
  it("recognises a v2.1 collection", () => {
    expect(postmanCollectionImporter.detect(input(collection([])))).toBe(1);
  });

  it("does not claim an environment file", () => {
    const environment = { name: "Local", values: [{ key: "a", value: "b" }] };
    expect(postmanCollectionImporter.detect(input(environment))).toBe(0);
  });

  it("rejects a file without an info block", () => {
    expect(() => parse({ item: [] })).toThrow(ImportError);
  });

  it("skips malformed items instead of failing", () => {
    const result = parse(collection([null, 42, "text", request("Good", { method: "GET", url: "https://a.dev" })]));
    expect(result.collections[0].requests).toHaveLength(1);
  });

  it("stops runaway nesting", () => {
    // Build a chain 40 folders deep.
    let node: Record<string, unknown> = {
      name: "leaf",
      item: [request("X", { method: "GET", url: "https://a.dev" })],
    };
    for (let i = 0; i < 40; i += 1) node = { name: `f${i}`, item: [node] };

    const result = parse(collection([node]));
    expect(result.warnings.some((w) => w.message.includes("25 deep"))).toBe(true);
  });
});

describe("environments", () => {
  const parseEnvironment = (json: unknown) => postmanEnvironmentImporter.parse(input(json));

  it("imports values with their enabled flag", () => {
    const result = parseEnvironment({
      name: "Local",
      values: [
        { key: "baseUrl", value: "http://localhost:8080", enabled: true },
        { key: "unused", value: "x", enabled: false },
      ],
    });

    expect(result.environments[0].name).toBe("Local");
    expect(result.environments[0].variables).toHaveLength(2);
    expect(result.environments[0].variables[1].enabled).toBe(false);
  });

  it("suggests secret for sensitive-looking names", () => {
    const result = parseEnvironment({
      name: "Local",
      values: [
        { key: "baseUrl", value: "http://localhost" },
        { key: "token", value: "abc" },
        { key: "apiKey", value: "k" },
        { key: "user_password", value: "p" },
      ],
    });

    const flags = Object.fromEntries(
      result.environments[0].variables.map((v) => [v.name, v.secret]),
    );
    expect(flags).toEqual({
      baseUrl: false,
      token: true,
      apiKey: true,
      user_password: true,
    });
  });

  it("respects Postman's own secret type", () => {
    const result = parseEnvironment({
      name: "Local",
      values: [{ key: "innocuous", value: "x", type: "secret" }],
    });
    expect(result.environments[0].variables[0].secret).toBe(true);
  });

  it("reports how many variables were flagged", () => {
    const result = parseEnvironment({
      name: "Local",
      values: [{ key: "token", value: "abc" }],
    });
    expect(result.warnings.some((w) => w.message.includes("marked as secret"))).toBe(true);
  });

  it("recognises an environment file", () => {
    const environment = { name: "Local", values: [] };
    expect(postmanEnvironmentImporter.detect(input(environment))).toBeGreaterThan(0.9);
  });

  it("does not claim a collection", () => {
    expect(postmanEnvironmentImporter.detect(input(collection([])))).toBe(0);
  });

  it("rejects a file without values", () => {
    expect(() => parseEnvironment({ name: "Local" })).toThrow(ImportError);
  });
});
