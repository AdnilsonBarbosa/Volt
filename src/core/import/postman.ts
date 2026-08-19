/**
 * Postman importers: collections (v2.0 / v2.1) and environments.
 *
 * The two schema versions differ mainly in how a URL is expressed — v2.0 often
 * carries a plain string, v2.1 an object with host/path/query arrays. Both are
 * handled by [`readUrl`].
 *
 * Postman's `{{variable}}` syntax matches ours, so URLs and bodies carry over
 * untouched. Anything that cannot be represented — scripts, OAuth flows — is
 * reported as a warning rather than dropped in silence.
 */
import { nanoid } from "nanoid";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue } from "../types";
import { emptyAuth, emptyOAuth2, HTTP_METHODS } from "../types";
import {
  emptyResult,
  ImportError,
  looksSensitive,
  type DetectInput,
  type ImportResult,
  type ImportWarning,
  type Importer,
  type ImportedFolder,
  type ImportedRequest,
} from "./types";

// ---------------------------------------------------------------------------
// Safe access helpers
// ---------------------------------------------------------------------------

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

const asString = (value: unknown): string =>
  typeof value === "string" ? value : typeof value === "number" ? String(value) : "";

const row = (key: string, value: string, enabled = true): KeyValue => ({
  id: nanoid(8),
  key,
  value,
  enabled,
});

/**
 * Whether a row is active.
 *
 * The two halves of the format disagree: collections mark a row off with
 * `disabled: true`, environments with `enabled: false`. Both are honoured.
 */
const isEnabled = (item: Record<string, unknown>): boolean =>
  item.disabled !== true && item.enabled !== false;

// ---------------------------------------------------------------------------
// URL
// ---------------------------------------------------------------------------

interface ReadUrl {
  url: string;
  params: KeyValue[];
}

/**
 * Reads a Postman URL in either of its two shapes.
 *
 * The `raw` string is preferred when present because it preserves the exact
 * text the user typed, variables included. The structured form is only used to
 * recover the query parameter table and their enabled flags.
 */
export function readUrl(value: unknown): ReadUrl {
  if (typeof value === "string") {
    return splitQuery(value);
  }

  if (!isObject(value)) return { url: "", params: [] };

  const raw = asString(value.raw);
  const query = asArray(value.query)
    .filter(isObject)
    .map((item) =>
      row(asString(item.key), asString(item.value), isEnabled(item)),
    )
    .filter((item) => item.key !== "");

  if (raw !== "") {
    const split = splitQuery(raw);
    // The structured query carries the enabled flags, which `raw` cannot.
    return { url: split.url, params: query.length > 0 ? query : split.params };
  }

  // Rebuild from the parts.
  const protocol = asString(value.protocol);
  const host = Array.isArray(value.host)
    ? value.host.map(asString).join(".")
    : asString(value.host);
  const port = asString(value.port);
  const path = Array.isArray(value.path)
    ? value.path.map(asString).join("/")
    : asString(value.path);

  let url = "";
  if (protocol) url += `${protocol}://`;
  url += host;
  if (port) url += `:${port}`;
  if (path) url += path.startsWith("/") ? path : `/${path}`;

  return { url, params: query };
}

function splitQuery(raw: string): ReadUrl {
  const index = raw.indexOf("?");
  if (index === -1) return { url: raw, params: [] };

  const params: KeyValue[] = [];
  for (const pair of raw.slice(index + 1).split("&")) {
    if (pair === "") continue;
    const separator = pair.indexOf("=");
    const key = separator >= 0 ? pair.slice(0, separator) : pair;
    const value = separator >= 0 ? pair.slice(separator + 1) : "";
    params.push(row(decodeSafe(key), decodeSafe(value)));
  }
  return { url: raw.slice(0, index), params };
}

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

// ---------------------------------------------------------------------------
// Headers, body, auth
// ---------------------------------------------------------------------------

function readHeaders(value: unknown): KeyValue[] {
  return asArray(value)
    .filter(isObject)
    .map((item) => row(asString(item.key), asString(item.value), isEnabled(item)))
    .filter((item) => item.key !== "");
}

function readBody(value: unknown, scope: string, warnings: ImportWarning[]): BodySpec {
  const empty: BodySpec = { type: "none", raw: "", form: [] };
  if (!isObject(value)) return empty;

  const mode = asString(value.mode);

  switch (mode) {
    case "raw": {
      const raw = asString(value.raw);
      if (raw === "") return empty;

      // Postman records the highlighting language here.
      const language = isObject(value.options)
        ? asString((value.options.raw as Record<string, unknown> | undefined)?.language)
        : "";

      if (language === "json" || looksLikeJson(raw)) {
        return { type: "json", raw, form: [] };
      }
      return { type: "text", raw, form: [] };
    }

    case "urlencoded":
      return {
        type: "urlencoded",
        raw: "",
        form: asArray(value.urlencoded)
          .filter(isObject)
          .map((item) => row(asString(item.key), asString(item.value), isEnabled(item))),
      };

    case "formdata": {
      const rows: KeyValue[] = [];
      for (const item of asArray(value.formdata).filter(isObject)) {
        if (asString(item.type) === "file") {
          // Postman keeps the path under `src`, which may be a list when the
          // field accepts several files. Fogo attaches one per row.
          const source = Array.isArray(item.src)
            ? asString(item.src[0])
            : asString(item.src);

          rows.push({ ...row(asString(item.key), source, isEnabled(item)), kind: "file" });

          if (Array.isArray(item.src) && item.src.length > 1) {
            warnings.push({
              scope,
              message: `Form field "${asString(item.key)}" attaches ${item.src.length} files; only the first was imported.`,
            });
          } else if (source === "") {
            warnings.push({
              scope,
              message: `Form field "${asString(item.key)}" is a file field with no file chosen.`,
            });
          }
          continue;
        }
        rows.push(row(asString(item.key), asString(item.value), isEnabled(item)));
      }
      return { type: "form", raw: "", form: rows };
    }

    case "file":
      warnings.push({ scope, message: "A binary file body was not imported." });
      return empty;

    case "graphql": {
      const graphql = isObject(value.graphql) ? value.graphql : {};
      const query = asString(graphql.query);
      if (query === "") {
        warnings.push({ scope, message: "A GraphQL body had no query and was not imported." });
        return empty;
      }
      // Postman stores the variables as text, exactly as Fogo does, so they
      // travel across without being reformatted — and a document holding a
      // `{{token}}` is not damaged by a round trip through JSON.parse.
      return { type: "graphql", raw: query, form: [], graphqlVariables: asString(graphql.variables) };
    }

    default:
      return empty;
  }
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return /\{\{[^}]+\}\}/.test(trimmed);
  }
}

/** Postman stores auth parameters as `[{ key, value }]` per scheme. */
function authParam(list: unknown, key: string): string {
  const found = asArray(list)
    .filter(isObject)
    .find((item) => asString(item.key) === key);
  return found ? asString(found.value) : "";
}

/**
 * What a request said about authorization.
 *
 * Postman distinguishes three states, and conflating the last two is what
 * makes an imported request send a token to an endpoint that never wanted one:
 *
 * * a configured scheme,
 * * `{"type": "noauth"}` — an explicit opt-out that must survive inheritance,
 * * nothing at all — inherit from the collection.
 */
export type AuthDeclaration =
  | { kind: "configured"; auth: AuthConfig }
  | { kind: "noauth" }
  | { kind: "unspecified" };

export function readAuthDeclaration(
  value: unknown,
  scope: string,
  warnings: ImportWarning[],
): AuthDeclaration {
  if (value === undefined || value === null) return { kind: "unspecified" };
  if (!isObject(value)) return { kind: "unspecified" };

  const type = asString(value.type);
  if (type === "") return { kind: "unspecified" };
  if (type === "noauth") return { kind: "noauth" };

  const auth = readAuth(value, scope, warnings);
  // A scheme we could not represent leaves the request without auth, but it
  // was still an explicit choice — inheriting a token over it would be wrong.
  return auth.type === "none" ? { kind: "noauth" } : { kind: "configured", auth };
}

export function readAuth(
  value: unknown,
  scope: string,
  warnings: ImportWarning[],
): AuthConfig {
  if (!isObject(value)) return emptyAuth();
  const type = asString(value.type);

  switch (type) {
    case "noauth":
      return emptyAuth();

    case "basic":
      return {
        ...emptyAuth(),
        type: "basic",
        username: authParam(value.basic, "username"),
        password: authParam(value.basic, "password"),
      };

    case "bearer":
      return { ...emptyAuth(), type: "bearer", token: authParam(value.bearer, "token") };

    case "digest":
      // Only the credentials carry across. Everything else in Postman's digest
      // block — realm, nonce, algorithm — is the server's to state, and a
      // stale copy of it would be worse than none.
      return {
        ...emptyAuth(),
        type: "digest",
        username: authParam(value.digest, "username"),
        password: authParam(value.digest, "password"),
      };

    case "apikey": {
      const location = authParam(value.apikey, "in");
      return {
        ...emptyAuth(),
        type: "apikey",
        apiKeyName: authParam(value.apikey, "key"),
        apiKeyValue: authParam(value.apikey, "value"),
        apiKeyLocation: location === "query" ? "query" : "header",
      };
    }

    case "oauth2": {
      const postmanGrant = authParam(value.oauth2, "grant_type");
      const tokenUrl = authParam(value.oauth2, "accessTokenUrl");

      // Postman's grant names are its own; these two are the ones Fogo can
      // complete without a browser.
      const grant =
        postmanGrant === "password_credentials"
          ? "password"
          : postmanGrant === "client_credentials"
            ? "client_credentials"
            : null;

      if (grant === null || tokenUrl === "") {
        // A flow Fogo cannot run yet, or one with nowhere to run it. The
        // access token Postman had cached is still worth keeping — it is
        // usually what makes the request work on the first try.
        const token = authParam(value.oauth2, "accessToken");
        warnings.push({
          scope,
          message: token
            ? `OAuth 2.0 (${postmanGrant || "unknown grant"}) was imported as a bearer token; the grant itself was not.`
            : `OAuth 2.0 (${postmanGrant || "unknown grant"}) was not imported.`,
        });
        return token ? { ...emptyAuth(), type: "bearer", token } : emptyAuth();
      }

      return {
        ...emptyAuth(),
        type: "oauth2",
        username: authParam(value.oauth2, "username"),
        password: authParam(value.oauth2, "password"),
        oauth2: {
          ...emptyOAuth2(),
          grant,
          tokenUrl,
          authUrl: authParam(value.oauth2, "authUrl"),
          clientId: authParam(value.oauth2, "clientId"),
          clientSecret: authParam(value.oauth2, "clientSecret"),
          scope: authParam(value.oauth2, "scope"),
          audience: authParam(value.oauth2, "audience"),
          // Postman spells the Basic form "header".
          clientAuth: authParam(value.oauth2, "client_authentication") === "header" ? "basic" : "body",
          redirectUri: authParam(value.oauth2, "redirect_uri"),
        },
      };
    }

    case "":
      return emptyAuth();

    default:
      warnings.push({ scope, message: `Authorization type "${type}" was not imported.` });
      return emptyAuth();
  }
}

// ---------------------------------------------------------------------------
// Items
// ---------------------------------------------------------------------------

function readMethod(value: unknown): HttpMethod {
  const upper = asString(value).toUpperCase();
  return (HTTP_METHODS as readonly string[]).includes(upper) ? (upper as HttpMethod) : "GET";
}

function readDescription(value: unknown): string {
  if (typeof value === "string") return value;
  if (isObject(value)) return asString(value.content);
  return "";
}

/**
 * Requests that did not configure auth, and whether each opted out.
 *
 * Tracked alongside the tree because `ImportedRequest` has no place for
 * "unspecified" — by the time a request leaves the importer it either has auth
 * or does not.
 */
const inheritable = new WeakSet<ImportedRequest>();

function readRequest(
  item: Record<string, unknown>,
  parentScope: string,
  warnings: ImportWarning[],
): ImportedRequest {
  const name = asString(item.name) || "Untitled request";
  const scope = parentScope ? `${parentScope} / ${name}` : name;
  const request = isObject(item.request) ? item.request : {};

  const { url, params } = readUrl(request.url);

  // Postman keeps scripts on the item, not the request.
  const events = asArray(item.event).filter(isObject);
  for (const event of events) {
    const listen = asString(event.listen);
    const script = isObject(event.script) ? asArray(event.script.exec).join("\n").trim() : "";
    if (script !== "") {
      warnings.push({
        scope,
        message: `The ${listen === "test" ? "test" : "pre-request"} script was not imported — scripting arrives in a later phase.`,
      });
    }
  }

  const declaration = readAuthDeclaration(request.auth, scope, warnings);

  const imported: ImportedRequest = {
    name,
    method: readMethod(request.method),
    url,
    params,
    headers: readHeaders(request.header),
    body: readBody(request.body, scope, warnings),
    auth: declaration.kind === "configured" ? declaration.auth : emptyAuth(),
    description: readDescription(request.description),
  };

  // Only a request that said nothing may inherit the collection's auth.
  if (declaration.kind === "unspecified") inheritable.add(imported);

  return imported;
}

/** Recursively reads an `item` array into folders and requests. */
function readItems(
  items: unknown[],
  parentScope: string,
  warnings: ImportWarning[],
  depth = 0,
): { folders: ImportedFolder[]; requests: ImportedRequest[] } {
  const folders: ImportedFolder[] = [];
  const requests: ImportedRequest[] = [];

  // A malformed file could nest without end; real collections never come close.
  if (depth > 25) {
    warnings.push({
      scope: parentScope || "Collection",
      message: "Folders nested more than 25 deep were not imported.",
    });
    return { folders, requests };
  }

  for (const entry of items) {
    if (!isObject(entry)) continue;

    // An item with its own `item` array is a folder.
    if (Array.isArray(entry.item)) {
      const name = asString(entry.name) || "Untitled folder";
      const scope = parentScope ? `${parentScope} / ${name}` : name;
      const child = readItems(entry.item, scope, warnings, depth + 1);
      folders.push({ name, folders: child.folders, requests: child.requests });
      continue;
    }

    if (entry.request !== undefined) {
      requests.push(readRequest(entry, parentScope, warnings));
    }
  }

  return { folders, requests };
}

// ---------------------------------------------------------------------------
// Collection importer
// ---------------------------------------------------------------------------

function schemaVersion(json: unknown): string {
  if (!isObject(json) || !isObject(json.info)) return "";
  return asString(json.info.schema);
}

/**
 * Unwraps the `{ "collection": { ... } }` envelope.
 *
 * Postman's API returns collections wrapped, and so do several export paths.
 * Without this the file is rejected outright as unrecognised.
 */
function unwrapCollection(json: unknown): Record<string, unknown> | null {
  if (!isObject(json)) return null;
  if (isObject(json.info) && Array.isArray(json.item)) return json;
  if (isObject(json.collection)) {
    const inner = json.collection;
    if (isObject(inner.info) && Array.isArray(inner.item)) return inner;
  }
  return null;
}

/** The same for `{ "environment": { ... } }`. */
function unwrapEnvironment(json: unknown): Record<string, unknown> | null {
  if (!isObject(json)) return null;
  if (Array.isArray(json.values) && !Array.isArray(json.item)) return json;
  if (isObject(json.environment) && Array.isArray(json.environment.values)) {
    return json.environment;
  }
  return null;
}

/**
 * Reads a `variable` array into our model.
 *
 * Values are coerced to text: Postman allows numbers and booleans, and a
 * variable holding `10` must not come back as an empty string.
 */
function readVariables(value: unknown): { name: string; value: string; enabled: boolean; secret: boolean }[] {
  return asArray(value)
    .filter(isObject)
    .map((item) => {
      const name = asString(item.key);
      return {
        name,
        value: asString(item.value),
        enabled: isEnabled(item),
        // Postman marks hidden values as "secret"; the rest is a guess by name.
        secret: asString(item.type) === "secret" || looksSensitive(name),
      };
    })
    .filter((item) => item.name !== "");
}

/**
 * Collects `variable` blocks from every level.
 *
 * Postman allows them on the collection, on folders and on individual requests.
 * Reading only the collection level leaves a collection whose requests import
 * correctly and whose variables are all missing — which is exactly how the bug
 * presented.
 *
 * Outer scopes are collected first, so an inner declaration of the same name
 * wins, matching Postman's own precedence.
 */
function collectAllVariables(root: Record<string, unknown>): ReturnType<typeof readVariables> {
  const byName = new Map<string, ReturnType<typeof readVariables>[number]>();

  const take = (value: unknown) => {
    for (const variable of readVariables(value)) {
      byName.set(variable.name, variable);
    }
  };

  take(root.variable);

  const walk = (items: unknown[], depth: number) => {
    if (depth > 25) return;
    for (const entry of items) {
      if (!isObject(entry)) continue;
      take(entry.variable);
      if (Array.isArray(entry.item)) walk(entry.item, depth + 1);
    }
  };

  walk(asArray(root.item), 0);
  return [...byName.values()];
}

export const postmanCollectionImporter: Importer = {
  format: "postman-collection",

  detect(input: DetectInput): number {
    const collection = unwrapCollection(input.json);
    if (!collection) return 0;

    const schema = schemaVersion(collection);
    if (schema.includes("v2.1.0")) return 1;
    if (schema.includes("v2.0.0")) return 1;
    if (schema.includes("collection")) return 0.9;
    // Shaped like a collection even without a recognisable schema URL.
    return 0.6;
  },

  parse(input: DetectInput): ImportResult {
    const json = unwrapCollection(input.json);
    if (!json) {
      throw new ImportError(
        "This file is not a Postman collection.",
        "A collection has an `info` block and an `item` list.",
      );
    }

    const schema = schemaVersion(json);
    const result = emptyResult("postman-collection");

    if (schema !== "" && !schema.includes("v2.0.0") && !schema.includes("v2.1.0")) {
      result.warnings.push({
        scope: "Collection",
        message: `Schema "${schema}" is not v2.0 or v2.1; the import may be incomplete.`,
      });
    }

    const info = isObject(json.info) ? json.info : {};
    const name = asString(info.name) || "Imported collection";
    const { folders, requests } = readItems(asArray(json.item), "", result.warnings);

    // Collection-level auth reaches only the requests that said nothing.
    const collectionAuth = readAuthDeclaration(json.auth, name, result.warnings);
    if (collectionAuth.kind === "configured") {
      applyInheritedAuth(folders, requests, collectionAuth.auth);
    }

    // Onto the collection, not into an environment. Postman applies these
    // whatever environment is selected — including none — so putting them in
    // an environment meant an imported collection resolved nothing until the
    // user found and selected one they never asked for.
    const variables = collectAllVariables(json);

    result.collections = [
      {
        name,
        description: readDescription(info.description),
        folders,
        requests,
        variables: variables.length > 0 ? variables : undefined,
      },
    ];

    return result;
  },
};

/**
 * Passes the collection's auth down to the requests that inherit it.
 *
 * A request carrying `"auth": {"type": "noauth"}` is skipped: Postman treats
 * that as "send nothing", and overriding it makes an imported request present
 * a token to an endpoint that rejects one.
 */
function applyInheritedAuth(
  folders: ImportedFolder[],
  requests: ImportedRequest[],
  auth: AuthConfig,
) {
  for (const request of requests) {
    if (inheritable.has(request)) request.auth = { ...auth };
  }
  for (const folder of folders) {
    applyInheritedAuth(folder.folders, folder.requests, auth);
  }
}

// ---------------------------------------------------------------------------
// Environment importer
// ---------------------------------------------------------------------------

export const postmanEnvironmentImporter: Importer = {
  format: "postman-environment",

  detect(input: DetectInput): number {
    const environment = unwrapEnvironment(input.json);
    if (!environment) return 0;
    if (typeof environment.name === "string") return 0.95;
    return 0.5;
  },

  parse(input: DetectInput): ImportResult {
    const json = unwrapEnvironment(input.json);
    if (!json) {
      throw new ImportError(
        "This file is not a Postman environment.",
        "An environment has a `values` list.",
      );
    }

    const result = emptyResult("postman-environment");
    const variables = readVariables(json.values);

    const flagged = variables.filter((v) => v.secret && v.value !== "");
    if (flagged.length > 0) {
      result.warnings.push({
        scope: "Environment",
        message: `${flagged.length} variable${flagged.length === 1 ? "" : "s"} looked sensitive and ${flagged.length === 1 ? "was" : "were"} marked as secret.`,
      });
    }

    result.environments = [
      { name: asString(json.name) || "Imported environment", variables },
    ];

    return result;
  },
};
