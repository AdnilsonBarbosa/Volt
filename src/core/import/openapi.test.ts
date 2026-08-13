import { describe, expect, it } from "vitest";
import { openApiImporter } from "./openapi";
import { parseImport, prepareInput } from "./detect";
import { countResult, ImportError, type DetectInput } from "./types";

function input(json: unknown): DetectInput {
  return { text: JSON.stringify(json), json };
}

const parse = (json: unknown) => openApiImporter.parse(input(json));

/** A small but complete OpenAPI 3 document. */
const OPENAPI_3 = {
  openapi: "3.0.3",
  info: { title: "Users API", description: "Manage users." },
  servers: [{ url: "https://api.example.com/v1" }],
  paths: {
    "/users": {
      get: {
        summary: "List users",
        tags: ["Users"],
        parameters: [
          { name: "page", in: "query", required: true, schema: { type: "integer", example: 2 } },
          { name: "filter", in: "query", schema: { type: "string" } },
          { name: "X-Trace", in: "header", schema: { type: "string", example: "abc" } },
        ],
      },
      post: {
        summary: "Create user",
        tags: ["Users"],
        requestBody: {
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  name: { type: "string", example: "volt" },
                  age: { type: "integer" },
                  active: { type: "boolean" },
                },
              },
            },
          },
        },
      },
    },
    "/users/{id}": {
      parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
      get: { summary: "Get user", tags: ["Users"] },
      delete: { operationId: "deleteUser", tags: ["Admin"] },
    },
  },
};

describe("OpenAPI 3", () => {
  it("creates one request per path and method", () => {
    const result = parse(OPENAPI_3);
    expect(countResult(result).requests).toBe(4);
  });

  it("names the collection after the document title", () => {
    expect(parse(OPENAPI_3).collections[0].name).toBe("Users API");
  });

  it("groups requests into folders by tag", () => {
    const result = parse(OPENAPI_3);
    const names = result.collections[0].folders.map((f) => f.name).sort();
    expect(names).toEqual(["Admin", "Users"]);
  });

  it("uses the summary as the request name, falling back to operationId", () => {
    const result = parse(OPENAPI_3);
    const users = result.collections[0].folders.find((f) => f.name === "Users")!;
    const admin = result.collections[0].folders.find((f) => f.name === "Admin")!;

    expect(users.requests.map((r) => r.name)).toContain("List users");
    expect(admin.requests[0].name).toBe("deleteUser");
  });

  // On the collection: the server URL describes this API, it is not one of
  // several environments to choose between. Requests send without a selection.
  it("turns the server into the collection's own baseUrl", () => {
    const result = parse(OPENAPI_3);
    expect(result.environments).toHaveLength(0);
    expect(result.collections[0].variables?.[0]).toMatchObject({
      name: "baseUrl",
      value: "https://api.example.com/v1",
    });
  });

  it("writes URLs against the variable rather than repeating the host", () => {
    const result = parse(OPENAPI_3);
    const users = result.collections[0].folders.find((f) => f.name === "Users")!;
    expect(users.requests[0].url).toBe("{{baseUrl}}/users");
  });

  it("turns a path template into a variable", () => {
    const result = parse(OPENAPI_3);
    const get = result.collections[0].folders
      .flatMap((f) => f.requests)
      .find((r) => r.name === "Get user")!;
    expect(get.url).toBe("{{baseUrl}}/users/{{id}}");
  });

  it("imports query parameters, disabling the optional ones", () => {
    const result = parse(OPENAPI_3);
    const list = result.collections[0].folders
      .flatMap((f) => f.requests)
      .find((r) => r.name === "List users")!;

    expect(list.params.map((p) => [p.key, p.enabled])).toEqual([
      ["page", true],
      ["filter", false],
    ]);
    expect(list.params[0].value).toBe("2");
  });

  it("imports header parameters", () => {
    const result = parse(OPENAPI_3);
    const list = result.collections[0].folders
      .flatMap((f) => f.requests)
      .find((r) => r.name === "List users")!;
    expect(list.headers.find((h) => h.key === "X-Trace")?.value).toBe("abc");
  });

  it("builds a JSON body from the schema", () => {
    const result = parse(OPENAPI_3);
    const create = result.collections[0].folders
      .flatMap((f) => f.requests)
      .find((r) => r.name === "Create user")!;

    expect(create.body.type).toBe("json");
    expect(JSON.parse(create.body.raw)).toEqual({ name: "volt", age: 0, active: true });
    expect(create.headers.find((h) => h.key === "Content-Type")?.value).toBe("application/json");
  });

  it("applies path-level parameters to every method", () => {
    const result = parse(OPENAPI_3);
    const remove = result.collections[0].folders
      .flatMap((f) => f.requests)
      .find((r) => r.name === "deleteUser")!;
    expect(remove.url).toContain("{{id}}");
  });

  it("substitutes server variable defaults", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [
        {
          url: "https://{region}.example.com",
          variables: { region: { default: "eu" } },
        },
      ],
      paths: { "/a": { get: {} } },
    });
    expect(result.collections[0].variables?.[0].value).toBe("https://eu.example.com");
  });
});

describe("references", () => {
  it("follows a $ref to a component schema", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      paths: {
        "/users": {
          post: {
            requestBody: {
              content: {
                "application/json": { schema: { $ref: "#/components/schemas/User" } },
              },
            },
          },
        },
      },
      components: {
        schemas: {
          User: {
            type: "object",
            properties: { name: { type: "string", example: "volt" } },
          },
        },
      },
    });

    const body = result.collections[0].requests[0].body;
    expect(JSON.parse(body.raw)).toEqual({ name: "volt" });
  });

  it("follows a $ref to a shared parameter", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      paths: {
        "/users": {
          get: { parameters: [{ $ref: "#/components/parameters/Page" }] },
        },
      },
      components: {
        parameters: {
          Page: { name: "page", in: "query", required: true, schema: { type: "integer" } },
        },
      },
    });

    expect(result.collections[0].requests[0].params[0].key).toBe("page");
  });

  it("warns about an external reference rather than fetching it", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      paths: {
        "/users": {
          post: {
            requestBody: {
              content: { "application/json": { schema: { $ref: "https://other.dev/schema.json" } } },
            },
          },
        },
      },
    });
    expect(result.warnings.some((w) => w.message.includes("External reference"))).toBe(true);
  });

  it("does not hang on a recursive schema", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      paths: {
        "/nodes": {
          post: {
            requestBody: {
              content: { "application/json": { schema: { $ref: "#/components/schemas/Node" } } },
            },
          },
        },
      },
      components: {
        schemas: {
          Node: {
            type: "object",
            properties: {
              name: { type: "string" },
              child: { $ref: "#/components/schemas/Node" },
            },
          },
        },
      },
    });
    expect(result.collections[0].requests).toHaveLength(1);
  });

  it("warns about a reference that does not exist", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      paths: {
        "/a": {
          post: {
            requestBody: {
              content: { "application/json": { schema: { $ref: "#/components/schemas/Missing" } } },
            },
          },
        },
      },
    });
    expect(result.warnings.some((w) => w.message.includes("could not be found"))).toBe(true);
  });
});

describe("security", () => {
  const withSecurity = (schemes: unknown, requirement: unknown) =>
    parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      security: requirement,
      paths: { "/a": { get: {} } },
      components: { securitySchemes: schemes },
    }).collections[0].requests[0].auth;

  it("maps http bearer to bearer auth", () => {
    const auth = withSecurity({ jwt: { type: "http", scheme: "bearer" } }, [{ jwt: [] }]);
    expect(auth).toMatchObject({ type: "bearer", token: "{{token}}" });
  });

  it("maps http basic to basic auth", () => {
    const auth = withSecurity({ b: { type: "http", scheme: "basic" } }, [{ b: [] }]);
    expect(auth.type).toBe("basic");
  });

  it("maps an api key scheme with its location", () => {
    const auth = withSecurity(
      { key: { type: "apiKey", name: "X-API-Key", in: "header" } },
      [{ key: [] }],
    );
    expect(auth).toMatchObject({
      type: "apikey",
      apiKeyName: "X-API-Key",
      apiKeyLocation: "header",
    });
  });

  it("falls back to a bearer placeholder for oauth2, with a warning", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      security: [{ oauth: [] }],
      paths: { "/a": { get: {} } },
      components: { securitySchemes: { oauth: { type: "oauth2", flows: {} } } },
    });
    expect(result.collections[0].requests[0].auth.type).toBe("bearer");
    expect(result.warnings.some((w) => w.message.includes("oauth2"))).toBe(true);
  });

  it("lets an operation override the document security", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      security: [{ jwt: [] }],
      paths: { "/a": { get: { security: [{ key: [] }] } } },
      components: {
        securitySchemes: {
          jwt: { type: "http", scheme: "bearer" },
          key: { type: "apiKey", name: "X-Key", in: "query" },
        },
      },
    });
    expect(result.collections[0].requests[0].auth.type).toBe("apikey");
  });
});

describe("Swagger 2.0", () => {
  const SWAGGER = {
    swagger: "2.0",
    info: { title: "Legacy API" },
    host: "api.legacy.com",
    basePath: "/v2",
    schemes: ["https"],
    paths: {
      "/pets": {
        get: {
          summary: "List pets",
          tags: ["Pets"],
          parameters: [{ name: "limit", in: "query", type: "integer", required: true }],
        },
        post: {
          summary: "Add pet",
          tags: ["Pets"],
          parameters: [
            {
              name: "body",
              in: "body",
              schema: {
                type: "object",
                properties: { name: { type: "string", example: "Rex" } },
              },
            },
          ],
        },
      },
    },
    securityDefinitions: { basicAuth: { type: "basic" } },
    security: [{ basicAuth: [] }],
  };

  it("builds the base URL from host, basePath and schemes", () => {
    const result = openApiImporter.parse(input(SWAGGER));
    expect(result.collections[0].variables?.[0].value).toBe("https://api.legacy.com/v2");
    expect(result.format).toBe("swagger");
  });

  it("imports operations and tags", () => {
    const result = openApiImporter.parse(input(SWAGGER));
    expect(countResult(result).requests).toBe(2);
    expect(result.collections[0].folders[0].name).toBe("Pets");
  });

  it("reads inline parameter types", () => {
    const result = openApiImporter.parse(input(SWAGGER));
    const list = result.collections[0].folders[0].requests.find((r) => r.name === "List pets")!;
    expect(list.params[0]).toMatchObject({ key: "limit", enabled: true });
  });

  it("reads a body parameter", () => {
    const result = openApiImporter.parse(input(SWAGGER));
    const add = result.collections[0].folders[0].requests.find((r) => r.name === "Add pet")!;
    expect(add.body.type).toBe("json");
    expect(JSON.parse(add.body.raw)).toEqual({ name: "Rex" });
  });

  it("maps the swagger basic security type", () => {
    const result = openApiImporter.parse(input(SWAGGER));
    expect(result.collections[0].folders[0].requests[0].auth.type).toBe("basic");
  });

  it("imports formData parameters as a urlencoded body", () => {
    const result = openApiImporter.parse(
      input({
        swagger: "2.0",
        info: { title: "X" },
        host: "a.dev",
        paths: {
          "/upload": {
            post: { parameters: [{ name: "field", in: "formData", type: "string" }] },
          },
        },
      }),
    );
    const request = result.collections[0].requests[0];
    expect(request.body.type).toBe("urlencoded");
    expect(request.body.form[0].key).toBe("field");
  });
});

describe("YAML and detection", () => {
  const YAML_SPEC = `
openapi: 3.0.0
info:
  title: YAML API
  description: Written in YAML.
servers:
  - url: https://yaml.example.com
paths:
  /items:
    get:
      summary: List items
      tags:
        - Items
      parameters:
        - name: page
          in: query
          required: true
          schema:
            type: integer
    post:
      summary: Create item
      tags:
        - Items
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                name:
                  type: string
                  example: widget
`;

  it("imports a YAML document", () => {
    const result = parseImport(YAML_SPEC, { fileName: "api.yaml" });
    expect(result.format).toBe("openapi");
    expect(result.collections[0].name).toBe("YAML API");
    expect(countResult(result).requests).toBe(2);
  });

  it("reads a YAML body schema", () => {
    const result = parseImport(YAML_SPEC);
    const create = result.collections[0].folders[0].requests.find(
      (r) => r.name === "Create item",
    )!;
    expect(JSON.parse(create.body.raw)).toEqual({ name: "widget" });
  });

  it("detects the format without being told", () => {
    const detected = prepareInput(YAML_SPEC);
    expect(openApiImporter.detect(detected)).toBe(1);
  });

  it("recognises a JSON document", () => {
    expect(openApiImporter.detect(input(OPENAPI_3))).toBe(1);
  });

  it("does not claim a Postman collection", () => {
    const postman = { info: { name: "X", schema: "v2.1.0" }, item: [] };
    expect(openApiImporter.detect(input(postman))).toBe(0);
  });
});

describe("errors", () => {
  it("rejects a document with no paths", () => {
    expect(() => parse({ openapi: "3.0.0", info: { title: "X" }, paths: {} })).toThrow(ImportError);
  });

  it("rejects a document whose paths hold no operations", () => {
    expect(() =>
      parse({ openapi: "3.0.0", info: { title: "X" }, paths: { "/a": { description: "x" } } }),
    ).toThrow(ImportError);
  });

  it("warns when no server is declared", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      paths: { "/a": { get: {} } },
    });
    expect(result.warnings.some((w) => w.message.includes("No server URL"))).toBe(true);
    expect(result.collections[0].requests[0].url).toBe("/a");
  });

  it("ignores malformed path items", () => {
    const result = parse({
      openapi: "3.0.0",
      info: { title: "X" },
      servers: [{ url: "https://a.dev" }],
      paths: { "/bad": null, "/good": { get: {} } },
    });
    expect(countResult(result).requests).toBe(1);
  });
});
