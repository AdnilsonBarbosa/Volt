/**
 * Turns the editor's request into the model the generators read.
 *
 * Two things happen here that must not be repeated per generator:
 *
 * * Variables are either kept as `{{name}}` or substituted. Secret variables
 *   are *never* substituted with their value — they become a named placeholder
 *   such as `YOUR_TOKEN`, because generated code gets pasted into chat windows
 *   and committed to repositories.
 * * Authorization becomes an ordinary header or query parameter, so no
 *   generator needs to know what Basic auth is.
 */
import type { Environment } from "../storage";
import type { AuthConfig, KeyValue, RequestSpec } from "../types";
import { isFileRow } from "../types";
import { buildQuery } from "./escape";
import type {
  NormalizedAuth,
  NormalizedBody,
  NormalizedHeader,
  NormalizedParam,
  NormalizedRequest,
} from "./types";
import { isAutomaticHeader } from "./types";

export type VariableMode = "keep" | "resolve";

export interface NormalizeOptions {
  /** `keep` leaves `{{name}}` in place; `resolve` substitutes values. */
  mode: VariableMode;
  environment?: Environment | null;
  /** Include the real values of secrets. Off by default and never silent. */
  revealSecrets?: boolean;
  /**
   * The collection's authorization, for a request set to inherit. Its
   * credential is blank — that value lives in the OS vault — so it becomes a
   * placeholder here.
   */
  inherited?: AuthConfig | null;
}

const PLACEHOLDER = /\{\{\s*([\w.-]+)\s*\}\}/g;

/** `apiToken` becomes `YOUR_API_TOKEN`. */
export function placeholderFor(name: string): string {
  const upper = name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .toUpperCase()
    .replace(/^_+|_+$/g, "");
  return `YOUR_${upper || "VALUE"}`;
}

/**
 * Replaces variables in one string according to the chosen mode.
 *
 * A variable that the environment does not define is left as written — the
 * generated code then still shows the author what is missing, rather than
 * quietly producing a URL with a hole in it.
 */
function substitute(
  text: string,
  options: NormalizeOptions,
  state: { placeholders: Set<string>; usedSecret: boolean },
): string {
  if (options.mode === "keep") return text;

  const variables = options.environment?.variables ?? [];

  return text.replace(PLACEHOLDER, (whole, name: string) => {
    const variable = variables.find((v) => v.name === name && v.enabled);
    if (!variable) return whole;

    if (variable.secret) {
      state.usedSecret = true;
      // The frontend never holds a secret's value, and would not print it
      // here even if it did.
      const placeholder = placeholderFor(name);
      state.placeholders.add(placeholder);
      return placeholder;
    }

    return variable.value;
  });
}

function enabledRows(rows: KeyValue[]): KeyValue[] {
  return rows.filter((row) => row.enabled && row.key.trim() !== "");
}

/**
 * A collection's authorization with its blank credential named.
 *
 * The value itself is in the OS vault and never reaches the webview, so
 * generating straight from it would produce code carrying no Authorization at
 * all — worse than code that plainly says where the token goes.
 */
function withPlaceholder(
  auth: AuthConfig,
  state: { placeholders: Set<string>; usedSecret: boolean },
): AuthConfig {
  const fill = (value: string, name: string) => {
    if (value !== "") return value;
    const placeholder = placeholderFor(name);
    state.placeholders.add(placeholder);
    state.usedSecret = true;
    return placeholder;
  };

  switch (auth.type) {
    case "basic":
    case "digest":
      return { ...auth, password: fill(auth.password, "password") };
    case "bearer":
      return { ...auth, token: fill(auth.token, "token") };
    case "apikey":
      return { ...auth, apiKeyValue: fill(auth.apiKeyValue, auth.apiKeyName || "apiKey") };
    default:
      return auth;
  }
}

function normalizeAuth(
  auth: AuthConfig,
  options: NormalizeOptions,
  state: { placeholders: Set<string>; usedSecret: boolean },
): NormalizedAuth {
  const value = (text: string) => substitute(text, options, state);

  switch (auth.type) {
    case "inherit": {
      const parent = options.inherited;
      // One hop only: a collection has nothing above it to inherit from.
      if (!parent || parent.type === "none" || parent.type === "inherit") {
        return { kind: "none" };
      }
      return normalizeAuth(withPlaceholder(parent, state), options, state);
    }
    case "basic":
      return {
        kind: "basic",
        username: value(auth.username),
        password: value(auth.password),
      };
    case "bearer":
      return { kind: "bearer", token: value(auth.token) };
    case "oauth2": {
      // The real token is fetched at send time, in Rust, and never enters this
      // window — so there is nothing here to emit but a named placeholder.
      // Emitting no header at all would hand the reader a snippet that
      // silently fails to authenticate.
      state.placeholders.add("YOUR_ACCESS_TOKEN");
      state.usedSecret = true;
      return { kind: "bearer", token: "YOUR_ACCESS_TOKEN" };
    }
    case "digest":
      return {
        kind: "digest",
        username: value(auth.username),
        password: value(auth.password),
      };
    case "apikey":
      return {
        kind: "apikey",
        apiKeyName: value(auth.apiKeyName),
        apiKeyValue: value(auth.apiKeyValue),
        apiKeyLocation: auth.apiKeyLocation,
      };
    default:
      return { kind: "none" };
  }
}

/**
 * A literal credential typed straight into the Authorization tab is still a
 * credential. Unless the caller opted in, it is replaced too.
 */
function protectLiteral(
  value: string | undefined,
  placeholder: string,
  options: NormalizeOptions,
  state: { placeholders: Set<string>; usedSecret: boolean },
): string {
  if (value === undefined || value === "") return "";
  if (options.revealSecrets) return value;
  // A variable reference is not itself a secret.
  if (/^\s*\{\{[^}]+\}\}\s*$/.test(value)) return value;
  // Nor is a placeholder we produced a moment ago.
  if (value.startsWith("YOUR_")) return value;

  state.usedSecret = true;
  state.placeholders.add(placeholder);
  return placeholder;
}

function normalizeBody(
  spec: RequestSpec,
  options: NormalizeOptions,
  state: { placeholders: Set<string>; usedSecret: boolean },
): NormalizedBody {
  const empty: NormalizedBody = { kind: "none", raw: "", fields: [] };
  const value = (text: string) => substitute(text, options, state);

  switch (spec.body.type) {
    case "json": {
      const raw = value(spec.body.raw);
      if (raw.trim() === "") return empty;
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // A body containing {{variables}} is not valid JSON; generators fall
        // back to emitting it as a string.
        parsed = undefined;
      }
      return { kind: "json", raw, fields: [], json: parsed };
    }

    case "graphql": {
      const query = value(spec.body.raw).trim();
      if (query === "") return empty;

      // Generated code posts the same one JSON document Volt sends, so what
      // the user copies out behaves identically to what they just ran. Built
      // with JSON.stringify for the same reason Rust builds it with serde: a
      // query containing a quote breaks any hand-rolled interpolation.
      const rawVariables = value(spec.body.graphqlVariables ?? "").trim();
      let variables: unknown = {};
      if (rawVariables !== "") {
        try {
          variables = JSON.parse(rawVariables);
        } catch {
          // Unparseable — usually a `{{variable}}` standing in for a number.
          // The document still has to be valid JSON, so the text goes in as a
          // string rather than being dropped without a word.
          variables = rawVariables;
        }
      }

      const payload = { query, variables };
      return { kind: "json", raw: JSON.stringify(payload, null, 2), fields: [], json: payload };
    }

    case "text": {
      const raw = value(spec.body.raw);
      return raw === "" ? empty : { kind: "text", raw, fields: [] };
    }

    case "urlencoded":
    case "form": {
      const fields = enabledRows(spec.body.form).map((row) => ({
        name: value(row.key),
        value: value(row.value),
        // Only multipart can carry a file; url-encoded is text by definition.
        ...(spec.body.type === "form" && isFileRow(row) ? { file: true } : {}),
      }));
      if (fields.length === 0) return empty;
      return { kind: spec.body.type === "form" ? "form" : "urlencoded", raw: "", fields };
    }

    default:
      return empty;
  }
}

/** `Create user` becomes `create-user`. */
export function slugify(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "request" : slug.slice(0, 60);
}

export function normalize(
  spec: RequestSpec,
  options: NormalizeOptions,
): NormalizedRequest {
  const state = { placeholders: new Set<string>(), usedSecret: false };
  const value = (text: string) => substitute(text, options, state);

  const params: NormalizedParam[] = enabledRows(spec.params).map((row) => ({
    name: value(row.key),
    value: value(row.value),
  }));

  const headers: NormalizedHeader[] = enabledRows(spec.headers)
    .filter((row) => !isAutomaticHeader(row.key))
    .map((row) => ({ name: value(row.key).trim(), value: value(row.value) }));

  const body = normalizeBody(spec, options, state);
  const auth = normalizeAuth(spec.auth, options, state);

  // Literal credentials are masked after resolution, so a resolved secret
  // variable is not masked twice.
  if (auth.kind === "basic" || auth.kind === "digest") {
    auth.password = protectLiteral(auth.password, "YOUR_PASSWORD", options, state);
  } else if (auth.kind === "bearer") {
    auth.token = protectLiteral(auth.token, "YOUR_TOKEN", options, state);
  } else if (auth.kind === "apikey") {
    auth.apiKeyValue = protectLiteral(auth.apiKeyValue, "YOUR_API_KEY", options, state);
  }

  // Authorization joins the ordinary headers or params, but only when the
  // request does not already set one by hand.
  const hasAuthHeader = headers.some((h) => h.name.toLowerCase() === "authorization");

  if (auth.kind === "basic" && !hasAuthHeader) {
    const encoded = base64(`${auth.username ?? ""}:${auth.password ?? ""}`);
    headers.push({ name: "Authorization", value: `Basic ${encoded}` });
  } else if (auth.kind === "bearer" && !hasAuthHeader && (auth.token ?? "") !== "") {
    const token = (auth.token ?? "").trim();
    headers.push({
      name: "Authorization",
      value: /^bearer\s/i.test(token) ? token : `Bearer ${token}`,
    });
  } else if (auth.kind === "apikey" && (auth.apiKeyName ?? "") !== "") {
    if (auth.apiKeyLocation === "query") {
      if (!params.some((p) => p.name === auth.apiKeyName)) {
        params.push({ name: auth.apiKeyName ?? "", value: auth.apiKeyValue ?? "" });
      }
    } else if (!headers.some((h) => h.name.toLowerCase() === auth.apiKeyName?.toLowerCase())) {
      headers.push({ name: auth.apiKeyName ?? "", value: auth.apiKeyValue ?? "" });
    }
  }

  // Give the body a content type when the user did not set one, so generated
  // code is correct without the reader having to know the default.
  let contentType = headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? null;
  if (contentType === null) {
    const implied = impliedContentType(body);
    if (implied) {
      contentType = implied;
      headers.push({ name: "Content-Type", value: implied });
    }
  }

  const baseUrl = stripQuery(value(spec.url));
  const query = buildQuery(params);
  const fullUrl = query === "" ? baseUrl : `${baseUrl}?${query}`;

  return {
    method: spec.method,
    url: baseUrl,
    fullUrl,
    params,
    headers,
    body,
    auth,
    contentType,
    slug: slugify(spec.name),
    containsSecretPlaceholder: state.usedSecret,
    placeholders: [...state.placeholders],
  };
}

function impliedContentType(body: NormalizedBody): string | null {
  switch (body.kind) {
    case "json":
      return "application/json";
    case "urlencoded":
      return "application/x-www-form-urlencoded";
    case "text":
      return "text/plain";
    // multipart needs a generated boundary, so the library sets it.
    default:
      return null;
  }
}

/** Query params live in `params`; the URL keeps only the path. */
function stripQuery(url: string): string {
  const index = url.indexOf("?");
  return index === -1 ? url : url.slice(0, index);
}

/** Base64 that works in the webview and in Node, for tests. */
function base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  if (typeof btoa === "function") return btoa(binary);
  return Buffer.from(value, "utf8").toString("base64");
}
