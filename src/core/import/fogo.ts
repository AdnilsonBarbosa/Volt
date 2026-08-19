/**
 * Reads back what `core/export/fogo.ts` writes.
 *
 * An export format nobody can open is not a backup, so this is the other half
 * of that file and the round-trip tests hold the two together.
 *
 * The reader is defensive throughout: a backup is typically opened months
 * later, possibly after being hand-edited, and a missing field should cost one
 * warning rather than the whole restore.
 */
import { nanoid } from "nanoid";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue, OAuth2Config } from "../types";
import { emptyAuth, emptyOAuth2, HTTP_METHODS } from "../types";
import { emptyTests, type Assertion, type Capture, type RequestTests } from "../tests/types";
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

const asBool = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

/** The version this reader was written against. */
const KNOWN_VERSION = 1;

function readRows(value: unknown): KeyValue[] {
  return asArray(value)
    .filter(isObject)
    .map((item) => ({
      id: nanoid(8),
      key: asString(item.key),
      value: asString(item.value),
      enabled: asBool(item.enabled, true),
      ...(asString(item.description) ? { description: asString(item.description) } : {}),
      // Anything other than "file" is text, including the absent case.
      ...(asString(item.kind) === "file" ? { kind: "file" as const } : {}),
    }))
    .filter((row) => row.key !== "");
}

const BODY_TYPES = ["none", "json", "graphql", "text", "form", "urlencoded"] as const;

function readBody(value: unknown): BodySpec {
  const empty: BodySpec = { type: "none", raw: "", form: [] };
  if (!isObject(value)) return empty;

  const type = asString(value.type);
  if (!(BODY_TYPES as readonly string[]).includes(type)) return empty;

  // Every half is kept regardless of the type, exactly as the editor holds
  // them, so switching a body back to JSON does not lose what was typed.
  return {
    type: type as BodySpec["type"],
    raw: asString(value.raw),
    form: readRows(value.form),
    graphqlVariables: asString(value.graphqlVariables),
  };
}

const GRANTS = ["client_credentials", "password", "authorization_code"] as const;

/**
 * The OAuth 2.0 settings, field by field.
 *
 * Unknown grants fall back to client credentials rather than being carried
 * through as text: an unrecognised grant would reach Rust and be refused there,
 * with nothing to say which file it came from.
 */
function readOAuth2(value: unknown): OAuth2Config {
  const empty = emptyOAuth2();
  if (!isObject(value)) return empty;

  const grant = asString(value.grant);
  const clientAuth = asString(value.clientAuth);

  return {
    grant: (GRANTS as readonly string[]).includes(grant)
      ? (grant as OAuth2Config["grant"])
      : empty.grant,
    tokenUrl: asString(value.tokenUrl),
    authUrl: asString(value.authUrl),
    clientId: asString(value.clientId),
    clientSecret: asString(value.clientSecret),
    scope: asString(value.scope),
    audience: asString(value.audience),
    clientAuth: clientAuth === "basic" ? "basic" : "body",
    redirectUri: asString(value.redirectUri),
    pkce: asBool(value.pkce, true),
    headerPrefix: asString(value.headerPrefix),
  };
}

function readAuth(value: unknown): AuthConfig {
  if (!isObject(value)) return emptyAuth();
  const base = emptyAuth();

  const type = asString(value.type);

  switch (type) {
    case "inherit":
      return { ...base, type: "inherit" };
    case "basic":
    case "digest":
      return {
        ...base,
        type,
        username: asString(value.username),
        password: asString(value.password),
      };
    case "bearer":
      return { ...base, type: "bearer", token: asString(value.token) };
    case "oauth2":
      return {
        ...base,
        type: "oauth2",
        username: asString(value.username),
        password: asString(value.password),
        oauth2: readOAuth2(value.oauth2),
      };
    case "apikey":
      return {
        ...base,
        type: "apikey",
        apiKeyName: asString(value.apiKeyName),
        apiKeyValue: asString(value.apiKeyValue),
        apiKeyLocation: asString(value.apiKeyLocation) === "query" ? "query" : "header",
      };
    default:
      return base;
  }
}

const TEST_SOURCES = ["status", "duration", "body", "header", "json"];
const CAPTURE_SOURCES = ["status", "body", "header", "json"];
const TEST_OPERATORS = [
  "equals",
  "notEquals",
  "contains",
  "notContains",
  "matches",
  "exists",
  "notExists",
  "lessThan",
  "greaterThan",
];

/**
 * Assertions and captures.
 *
 * A rule with an unrecognised source or operator is dropped rather than
 * imported as something it is not — a test that silently checks the wrong
 * thing is worse than one that is missing.
 */
function readTests(value: unknown, scope: string, warnings: ImportWarning[]): RequestTests {
  if (!isObject(value)) return emptyTests();
  let dropped = 0;

  const assertions: Assertion[] = asArray(value.assertions)
    .filter(isObject)
    .map((item) => {
      const source = asString(item.source);
      const operator = asString(item.operator);
      if (!TEST_SOURCES.includes(source) || !TEST_OPERATORS.includes(operator)) {
        dropped += 1;
        return null;
      }
      return {
        id: nanoid(8),
        enabled: asBool(item.enabled, true),
        source: source as Assertion["source"],
        path: asString(item.path),
        operator: operator as Assertion["operator"],
        expected: asString(item.expected),
      };
    })
    .filter((item): item is Assertion => item !== null);

  const captures: Capture[] = asArray(value.captures)
    .filter(isObject)
    .map((item) => {
      const source = asString(item.source);
      const variable = asString(item.variable);
      if (!CAPTURE_SOURCES.includes(source) || variable === "") {
        dropped += 1;
        return null;
      }
      return {
        id: nanoid(8),
        enabled: asBool(item.enabled, true),
        source: source as Capture["source"],
        path: asString(item.path),
        variable,
        secret: asBool(item.secret, false),
      };
    })
    .filter((item): item is Capture => item !== null);

  if (dropped > 0) {
    warnings.push({
      scope,
      message: `${dropped} test rule${dropped === 1 ? "" : "s"} could not be read and ${dropped === 1 ? "was" : "were"} not imported.`,
    });
  }

  return { assertions, captures };
}

function readMethod(value: unknown, scope: string, warnings: ImportWarning[]): HttpMethod {
  const method = asString(value).toUpperCase();
  if ((HTTP_METHODS as readonly string[]).includes(method)) return method as HttpMethod;

  if (method !== "") {
    warnings.push({ scope, message: `Unsupported method “${method}” — imported as GET.` });
  }
  return "GET";
}

function readRequest(
  value: unknown,
  scope: string,
  warnings: ImportWarning[],
): ImportedRequest | null {
  if (!isObject(value)) return null;

  const name = asString(value.name) || "Untitled";
  const where = scope === "" ? name : `${scope} / ${name}`;

  return {
    name,
    method: readMethod(value.method, where, warnings),
    url: asString(value.url),
    params: readRows(value.params),
    headers: readRows(value.headers),
    body: readBody(value.body),
    auth: readAuth(value.auth),
    tests: readTests(value.tests, where, warnings),
    ...(asString(value.description) ? { description: asString(value.description) } : {}),
  };
}

function readFolder(
  value: unknown,
  scope: string,
  warnings: ImportWarning[],
  depth: number,
): ImportedFolder | null {
  if (!isObject(value)) return null;
  if (depth > 25) {
    warnings.push({ scope, message: "Folders nested deeper than 25 levels were not imported." });
    return null;
  }

  const name = asString(value.name) || "Untitled";
  const where = scope === "" ? name : `${scope} / ${name}`;

  return {
    name,
    requests: asArray(value.requests)
      .map((item) => readRequest(item, where, warnings))
      .filter((item): item is ImportedRequest => item !== null),
    folders: asArray(value.folders)
      .map((item) => readFolder(item, where, warnings, depth + 1))
      .filter((item): item is ImportedFolder => item !== null),
  };
}

/**
 * Confident only about its own marker.
 *
 * The `format` field exists precisely so this never has to guess, and so a
 * Postman file is never mistaken for ours.
 */
/**
 * Our own marker, and the one used before the application was renamed.
 *
 * A file someone exported last month is still their collection. Refusing it
 * because the product changed name would be a failure of ours, not theirs.
 */
const MARKERS = ["fogo.collection", "volt.collection"];

const isOurs = (format: unknown): boolean =>
  typeof format === "string" && MARKERS.includes(format);

function detect(input: DetectInput): number {
  if (!isObject(input.json)) return 0;
  if (!isOurs(input.json.format)) return 0;

  // A collection folder's `fogo.json` carried this same marker in the first
  // build that wrote one. It is not an export: it names the collection and
  // holds none of its requests, so claiming it here produced an empty
  // collection with full confidence and no warning.
  return isObject(input.json.collection) ? 1 : 0;
}

function parse(input: DetectInput): ImportResult {
  if (!isObject(input.json) || !isOurs(input.json.format)) {
    throw new ImportError("This is not a Fogo collection file.");
  }
  // Reachable when the format was forced by hand, which is the one way past
  // `detect`.
  if (!isObject(input.json.collection)) {
    throw new ImportError(
      "This is the manifest of a Fogo collection folder, not an exported collection.",
      "Use the folder button above the collection list and choose the folder itself.",
    );
  }

  const result = emptyResult("fogo");
  const warnings = result.warnings;

  const version = typeof input.json.version === "number" ? input.json.version : 0;
  if (version > KNOWN_VERSION) {
    // Read it anyway — the shape is additive — but say so plainly.
    warnings.push({
      scope: "File",
      message: `This file was written by a newer version of Fogo (format ${version}). Anything it added will not be imported.`,
    });
  }

  const collection = isObject(input.json.collection) ? input.json.collection : {};
  const name = asString(collection.name) || "Imported collection";

  result.collections.push({
    name,
    description: asString(collection.description),
    requests: asArray(collection.requests)
      .map((item) => readRequest(item, "", warnings))
      .filter((item): item is ImportedRequest => item !== null),
    folders: asArray(collection.folders)
      .map((item) => readFolder(item, "", warnings, 0))
      .filter((item): item is ImportedFolder => item !== null),
  });

  const variables = asArray(input.json.variables)
    .filter(isObject)
    .map((item) => ({
      name: asString(item.name),
      value: asString(item.value),
      enabled: asBool(item.enabled, true),
      // The flag travels with the file, so a secret stays a secret on restore
      // even though its value was never written.
      secret: asBool(item.secret, false),
    }))
    .filter((variable) => variable.name !== "");

  if (variables.length > 0) {
    result.environments.push({ name, variables });

    const blanked = variables.filter((variable) => variable.secret && variable.value === "");
    if (blanked.length > 0) {
      warnings.push({
        scope: "Variables",
        message: `${blanked.length} secret ${blanked.length === 1 ? "value was" : "values were"} not in the file and must be entered again: ${blanked
          .map((variable) => variable.name)
          .join(", ")}.`,
      });
    }
  }

  return result;
}

export const fogoImporter: Importer = { format: "fogo", detect, parse };
