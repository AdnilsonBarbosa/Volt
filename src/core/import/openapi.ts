/**
 * OpenAPI 3.x and Swagger 2.0 importer.
 *
 * A spec describes an API rather than a set of saved calls, so the import is a
 * translation: each path+method becomes a request, `tags` become folders, and
 * the first server becomes a `{{baseUrl}}` variable so the requests stay short
 * and switchable.
 *
 * `$ref` is resolved against the document's own components. External refs are
 * reported rather than fetched — an importer must never make network calls on
 * behalf of a file it was handed.
 */
import { nanoid } from "nanoid";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue } from "../types";
import { emptyAuth, HTTP_METHODS } from "../types";
import {
  emptyResult,
  ImportError,
  type DetectInput,
  type ImportResult,
  type ImportWarning,
  type Importer,
  type ImportedFolder,
  type ImportedRequest,
} from "./types";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const asString = (value: unknown): string => (typeof value === "string" ? value : "");

const row = (key: string, value: string, enabled = true): KeyValue => ({
  id: nanoid(8),
  key,
  value,
  enabled,
});

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"] as const;

/** Follows `$ref` pointers inside the same document. */
class RefResolver {
  private readonly seen = new Set<string>();

  constructor(
    private readonly root: Record<string, unknown>,
    private readonly warnings: ImportWarning[],
    private readonly scope: string,
  ) {}

  resolve(value: unknown, depth = 0): unknown {
    if (!isObject(value)) return value;

    const ref = asString(value.$ref);
    if (ref === "") return value;

    if (!ref.startsWith("#/")) {
      this.warnOnce(ref, `External reference "${ref}" was not followed.`);
      return {};
    }
    if (depth > 20) {
      this.warnOnce(ref, `Reference "${ref}" nests too deeply and was skipped.`);
      return {};
    }

    let node: unknown = this.root;
    for (const rawSegment of ref.slice(2).split("/")) {
      // JSON Pointer escapes.
      const segment = rawSegment.replace(/~1/g, "/").replace(/~0/g, "~");
      // The path breaks as soon as a segment is missing or not an object —
      // either way the target does not exist, and the user should hear so.
      if (!isObject(node) || node[segment] === undefined) {
        this.warnOnce(ref, `Reference "${ref}" could not be found in the document.`);
        return {};
      }
      node = node[segment];
    }

    return this.resolve(node, depth + 1);
  }

  private warnOnce(key: string, message: string) {
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.warnings.push({ scope: this.scope, message });
  }
}

// ---------------------------------------------------------------------------
// Example generation
// ---------------------------------------------------------------------------

/**
 * Builds a placeholder value from a JSON Schema.
 *
 * Uses `example`/`default` when the spec provides one, otherwise a value that
 * matches the declared type — enough for the request body to be a useful
 * starting point rather than an empty editor.
 */
function exampleFromSchema(schema: unknown, resolver: RefResolver, depth = 0): unknown {
  const node = resolver.resolve(schema, depth);
  if (!isObject(node) || depth > 8) return null;

  if (node.example !== undefined) return node.example;
  if (node.default !== undefined) return node.default;
  if (Array.isArray(node.enum) && node.enum.length > 0) return node.enum[0];

  // A composed schema: take the first branch as representative.
  for (const key of ["allOf", "oneOf", "anyOf"]) {
    const branches = asArray(node[key]);
    if (branches.length > 0) {
      if (key === "allOf") {
        // Merge every branch, which is what allOf means.
        const merged: Record<string, unknown> = {};
        for (const branch of branches) {
          const value = exampleFromSchema(branch, resolver, depth + 1);
          if (isObject(value)) Object.assign(merged, value);
        }
        return merged;
      }
      return exampleFromSchema(branches[0], resolver, depth + 1);
    }
  }

  const type = asString(node.type) || (node.properties ? "object" : "");

  switch (type) {
    case "object": {
      const properties = isObject(node.properties) ? node.properties : {};
      const out: Record<string, unknown> = {};
      for (const [name, property] of Object.entries(properties)) {
        out[name] = exampleFromSchema(property, resolver, depth + 1);
      }
      return out;
    }
    case "array":
      return [exampleFromSchema(node.items, resolver, depth + 1)].filter((v) => v !== null);
    case "integer":
      return 0;
    case "number":
      return 0;
    case "boolean":
      return true;
    case "string": {
      const format = asString(node.format);
      if (format === "date-time") return "1970-01-01T00:00:00Z";
      if (format === "date") return "1970-01-01";
      if (format === "uuid") return "00000000-0000-0000-0000-000000000000";
      if (format === "email") return "user@example.com";
      return "";
    }
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Parameters
// ---------------------------------------------------------------------------

interface Collected {
  params: KeyValue[];
  headers: KeyValue[];
  /** Path template values, substituted into the URL. */
  pathValues: Map<string, string>;
}

function collectParameters(
  list: unknown[],
  resolver: RefResolver,
  collected: Collected,
) {
  for (const raw of list) {
    const parameter = resolver.resolve(raw);
    if (!isObject(parameter)) continue;

    const name = asString(parameter.name);
    if (name === "") continue;

    const location = asString(parameter.in);
    const required = parameter.required === true;

    // Swagger 2 keeps the schema fields inline; OpenAPI 3 nests them.
    const schema = parameter.schema ?? parameter;
    const example =
      parameter.example ?? exampleFromSchema(schema, resolver);
    const value =
      example === null || example === undefined || isObject(example) || Array.isArray(example)
        ? ""
        : String(example);

    switch (location) {
      case "query":
        // Optional parameters come in disabled so the request works as-is.
        collected.params.push(row(name, value, required));
        break;
      case "header":
        collected.headers.push(row(name, value, required));
        break;
      case "path":
        collected.pathValues.set(name, value !== "" ? value : `{{${name}}}`);
        break;
      default:
        break;
    }
  }
}

/** Replaces `{id}` in a path with the collected value, or a `{{id}}` variable. */
function fillPath(path: string, values: Map<string, string>): string {
  return path.replace(/\{([^}]+)\}/g, (_, name: string) => values.get(name) ?? `{{${name}}}`);
}

// ---------------------------------------------------------------------------
// Bodies
// ---------------------------------------------------------------------------

function readRequestBody(
  operation: Record<string, unknown>,
  resolver: RefResolver,
  headers: KeyValue[],
  scope: string,
  warnings: ImportWarning[],
): BodySpec {
  const empty: BodySpec = { type: "none", raw: "", form: [] };

  // --- OpenAPI 3 -------------------------------------------------------
  const requestBody = resolver.resolve(operation.requestBody);
  if (isObject(requestBody) && isObject(requestBody.content)) {
    const content = requestBody.content;
    const types = Object.keys(content);
    const chosen =
      types.find((t) => t.includes("json")) ??
      types.find((t) => t.includes("x-www-form-urlencoded")) ??
      types.find((t) => t.includes("form-data")) ??
      types[0];

    if (chosen === undefined) return empty;

    const media = isObject(content[chosen]) ? (content[chosen] as Record<string, unknown>) : {};
    const example = media.example ?? exampleFromSchema(media.schema, resolver);

    if (!headers.some((h) => h.key.toLowerCase() === "content-type")) {
      headers.push(row("Content-Type", chosen));
    }

    if (chosen.includes("json")) {
      return { type: "json", raw: JSON.stringify(example ?? {}, null, 2), form: [] };
    }
    if (chosen.includes("x-www-form-urlencoded") || chosen.includes("form-data")) {
      const rows = isObject(example)
        ? Object.entries(example).map(([key, value]) => row(key, stringifyLeaf(value)))
        : [];
      return {
        type: chosen.includes("form-data") ? "form" : "urlencoded",
        raw: "",
        form: rows,
      };
    }
    if (chosen.startsWith("text/")) {
      return { type: "text", raw: typeof example === "string" ? example : "", form: [] };
    }

    warnings.push({ scope, message: `Body type "${chosen}" was imported as text.` });
    return { type: "text", raw: "", form: [] };
  }

  // --- Swagger 2 -------------------------------------------------------
  const bodyParameter = asArray(operation.parameters)
    .map((p) => resolver.resolve(p))
    .filter(isObject)
    .find((p) => asString(p.in) === "body");

  if (bodyParameter) {
    const example = exampleFromSchema(bodyParameter.schema, resolver);
    if (!headers.some((h) => h.key.toLowerCase() === "content-type")) {
      headers.push(row("Content-Type", "application/json"));
    }
    return { type: "json", raw: JSON.stringify(example ?? {}, null, 2), form: [] };
  }

  const formParameters = asArray(operation.parameters)
    .map((p) => resolver.resolve(p))
    .filter(isObject)
    .filter((p) => asString(p.in) === "formData");

  if (formParameters.length > 0) {
    return {
      type: "urlencoded",
      raw: "",
      form: formParameters.map((p) => row(asString(p.name), "")),
    };
  }

  return empty;
}

function stringifyLeaf(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

// ---------------------------------------------------------------------------
// Security
// ---------------------------------------------------------------------------

/** Maps a security scheme onto our auth model. */
function readSecurity(
  operation: Record<string, unknown>,
  root: Record<string, unknown>,
  resolver: RefResolver,
  scope: string,
  warnings: ImportWarning[],
): AuthConfig {
  const requirements = asArray(operation.security ?? root.security);
  if (requirements.length === 0) return emptyAuth();

  const first = requirements.find(isObject);
  if (!first) return emptyAuth();

  const schemeName = Object.keys(first)[0];
  if (schemeName === undefined) return emptyAuth();

  // OpenAPI 3 puts schemes under components; Swagger 2 under securityDefinitions.
  const components = isObject(root.components) ? root.components : {};
  const catalogue = isObject(components.securitySchemes)
    ? components.securitySchemes
    : isObject(root.securityDefinitions)
      ? root.securityDefinitions
      : {};

  const scheme = resolver.resolve((catalogue as Record<string, unknown>)[schemeName]);
  if (!isObject(scheme)) return emptyAuth();

  const type = asString(scheme.type).toLowerCase();

  if (type === "http") {
    const httpScheme = asString(scheme.scheme).toLowerCase();
    if (httpScheme === "bearer") return { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    if (httpScheme === "basic") {
      return { ...emptyAuth(), type: "basic", username: "{{username}}", password: "{{password}}" };
    }
    if (httpScheme === "digest") {
      return { ...emptyAuth(), type: "digest", username: "{{username}}", password: "{{password}}" };
    }
    warnings.push({ scope, message: `HTTP auth scheme "${httpScheme}" was not imported.` });
    return emptyAuth();
  }

  if (type === "apikey") {
    const location = asString(scheme.in);
    return {
      ...emptyAuth(),
      type: "apikey",
      apiKeyName: asString(scheme.name) || "X-API-Key",
      apiKeyValue: "{{apiKey}}",
      apiKeyLocation: location === "query" ? "query" : "header",
    };
  }

  // Swagger 2 spelled basic auth as its own type.
  if (type === "basic") {
    return { ...emptyAuth(), type: "basic", username: "{{username}}", password: "{{password}}" };
  }

  if (type === "oauth2" || type === "openidconnect") {
    warnings.push({
      scope,
      message: `${schemeName} uses ${type}; a bearer token placeholder was used instead.`,
    });
    return { ...emptyAuth(), type: "bearer", token: "{{token}}" };
  }

  return emptyAuth();
}

// ---------------------------------------------------------------------------
// Servers
// ---------------------------------------------------------------------------

/** The base URL, from OpenAPI `servers` or Swagger `host`+`basePath`. */
function readBaseUrl(root: Record<string, unknown>): string {
  const servers = asArray(root.servers).filter(isObject);
  if (servers.length > 0) {
    let url = asString(servers[0].url);
    // Server variables get their default substituted in.
    const variables = isObject(servers[0].variables) ? servers[0].variables : {};
    url = url.replace(/\{([^}]+)\}/g, (match, name: string) => {
      const variable = variables[name];
      return isObject(variable) ? asString(variable.default) || match : match;
    });
    return url.replace(/\/+$/, "");
  }

  const host = asString(root.host);
  if (host !== "") {
    const schemes = asArray(root.schemes).map(asString).filter(Boolean);
    const scheme = schemes.includes("https") ? "https" : (schemes[0] ?? "https");
    const basePath = asString(root.basePath).replace(/\/+$/, "");
    return `${scheme}://${host}${basePath}`;
  }

  return "";
}

// ---------------------------------------------------------------------------
// Importer
// ---------------------------------------------------------------------------

function operationName(
  operation: Record<string, unknown>,
  method: string,
  path: string,
): string {
  const summary = asString(operation.summary).trim();
  if (summary !== "") return summary;
  const operationId = asString(operation.operationId).trim();
  if (operationId !== "") return operationId;
  return `${method.toUpperCase()} ${path}`;
}

function parseSpec(root: Record<string, unknown>, isSwagger: boolean): ImportResult {
  const result = emptyResult(isSwagger ? "swagger" : "openapi");
  const warnings = result.warnings;

  const info = isObject(root.info) ? root.info : {};
  const title = asString(info.title) || "Imported API";

  const paths = isObject(root.paths) ? root.paths : {};
  if (Object.keys(paths).length === 0) {
    throw new ImportError(
      "The document describes no paths.",
      "An OpenAPI or Swagger document needs a `paths` object.",
    );
  }

  const baseUrl = readBaseUrl(root);
  // Folders keyed by tag, so requests group the way the API author intended.
  const byTag = new Map<string, ImportedFolder>();
  const untagged: ImportedRequest[] = [];

  for (const [path, rawItem] of Object.entries(paths)) {
    if (!isObject(rawItem)) continue;

    // Parameters declared once for every method on the path.
    const sharedParameters = asArray(rawItem.parameters);

    for (const method of METHODS) {
      const operation = rawItem[method];
      if (!isObject(operation)) continue;

      const scope = `${method.toUpperCase()} ${path}`;
      const resolver = new RefResolver(root, warnings, scope);

      const collected: Collected = {
        params: [],
        headers: [],
        pathValues: new Map(),
      };
      collectParameters(sharedParameters, resolver, collected);
      collectParameters(asArray(operation.parameters), resolver, collected);

      const body = readRequestBody(operation, resolver, collected.headers, scope, warnings);
      const auth = readSecurity(operation, root, resolver, scope, warnings);

      const filledPath = fillPath(path, collected.pathValues);
      const url = baseUrl !== "" ? `{{baseUrl}}${filledPath}` : filledPath;

      const upper = method.toUpperCase();
      const request: ImportedRequest = {
        name: operationName(operation, method, path),
        method: (HTTP_METHODS as readonly string[]).includes(upper)
          ? (upper as HttpMethod)
          : "GET",
        url,
        params: collected.params,
        headers: collected.headers,
        body,
        auth,
        description: asString(operation.description),
      };

      const tags = asArray(operation.tags).map(asString).filter(Boolean);
      if (tags.length === 0) {
        untagged.push(request);
        continue;
      }

      const tag = tags[0];
      const folder = byTag.get(tag) ?? { name: tag, folders: [], requests: [] };
      folder.requests.push(request);
      byTag.set(tag, folder);
    }
  }

  const totalRequests = untagged.length + [...byTag.values()].reduce((n, f) => n + f.requests.length, 0);
  if (totalRequests === 0) {
    throw new ImportError(
      "No operations were found in the document.",
      "Each path needs at least one method such as get or post.",
    );
  }

  result.collections = [
    {
      name: title,
      description: asString(info.description),
      folders: [...byTag.values()],
      requests: untagged,
      // The server URL is a property of this API, not a choice between
      // environments — so it goes on the collection and the requests send
      // without anything having to be selected first.
      variables:
        baseUrl !== ""
          ? [{ name: "baseUrl", value: baseUrl, enabled: true, secret: false }]
          : undefined,
    },
  ];

  if (baseUrl === "") {
    warnings.push({
      scope: "Document",
      message: "No server URL was declared, so the requests use relative paths.",
    });
  }

  return result;
}

export const openApiImporter: Importer = {
  format: "openapi",

  detect(input: DetectInput): number {
    const json = input.json;
    if (!isObject(json)) return 0;
    if (typeof json.openapi === "string" && json.openapi.startsWith("3")) return 1;
    if (typeof json.swagger === "string" && json.swagger.startsWith("2")) return 1;
    // Shaped like a spec without the version marker.
    if (isObject(json.paths) && isObject(json.info)) return 0.7;
    return 0;
  },

  parse(input: DetectInput): ImportResult {
    const json = input.json;
    if (!isObject(json)) {
      throw new ImportError("This file is not an OpenAPI document.");
    }
    const isSwagger = typeof json.swagger === "string" && json.swagger.startsWith("2");
    return parseSpec(json, isSwagger);
  },
};
