/**
 * Postman collection v2.1 export.
 *
 * Written so Postman itself accepts it, and so our own importer reads it back
 * to the same collection — the round-trip tests assert exactly that.
 */
import { isFileRow, type AuthConfig, type BodySpec, type KeyValue } from "../types";
import { exportableVariables, type ExportFolder, type ExportFormat, type ExportRequest, type ExportTree } from "./index";

const SCHEMA = "https://schema.getpostman.com/json/collection/v2.1.0/collection.json";

function rows(list: KeyValue[]) {
  return list
    .filter((row) => row.key.trim() !== "")
    .map((row) => ({
      key: row.key,
      value: row.value,
      // Postman spells "off" as `disabled`, not `enabled: false`.
      ...(row.enabled ? {} : { disabled: true }),
      ...(row.description ? { description: row.description } : {}),
    }));
}

/**
 * The structured URL Postman prefers.
 *
 * `raw` carries the text exactly as written, variables included; the query
 * array exists so Postman can show the params table and their enabled flags.
 */
function url(request: ExportRequest) {
  const enabled = request.params.filter((p) => p.key.trim() !== "");
  const query = enabled
    .map((p) => `${encodeURIComponent(p.key)}=${encodeURIComponent(p.value)}`)
    .join("&");

  const base = request.url;
  const raw = query === "" ? base : `${base}${base.includes("?") ? "&" : "?"}${query}`;

  return {
    raw,
    ...(enabled.length > 0 ? { query: rows(request.params) } : {}),
  };
}

function body(spec: BodySpec) {
  switch (spec.type) {
    case "json":
      return {
        mode: "raw",
        raw: spec.raw,
        options: { raw: { language: "json" } },
      };
    case "graphql":
      // Postman's own shape, so a collection exported from Fogo opens in
      // Postman with the query and the variables in their two panes rather
      // than as one blob of raw JSON.
      return {
        mode: "graphql",
        graphql: { query: spec.raw, variables: spec.graphqlVariables ?? "" },
      };

    case "text":
      return { mode: "raw", raw: spec.raw };
    case "urlencoded":
      return { mode: "urlencoded", urlencoded: rows(spec.form) };
    case "form":
      return {
        mode: "formdata",
        // Postman spells a file field `type: "file"` with the path under
        // `src`, which is exactly how it reads one back.
        formdata: spec.form
          .filter((row) => row.key.trim() !== "")
          .map((row) => {
            const base = {
              key: row.key,
              ...(row.enabled ? {} : { disabled: true }),
              ...(row.description ? { description: row.description } : {}),
            };
            return isFileRow(row)
              ? { ...base, type: "file", src: row.value }
              : { ...base, type: "text", value: row.value };
          }),
      };
    default:
      return undefined;
  }
}

function auth(config: AuthConfig) {
  switch (config.type) {
    case "basic":
      return {
        type: "basic",
        basic: [
          { key: "username", value: config.username, type: "string" },
          { key: "password", value: config.password, type: "string" },
        ],
      };
    case "bearer":
      return { type: "bearer", bearer: [{ key: "token", value: config.token, type: "string" }] };
    case "oauth2":
      // Postman's own oauth2 block. The access token is absent because Fogo
      // never holds one outside Rust — the reader signs in on their side.
      return {
        type: "oauth2",
        oauth2: [
          { key: "grant_type", value: config.oauth2?.grant ?? "client_credentials", type: "string" },
          { key: "accessTokenUrl", value: config.oauth2?.tokenUrl ?? "", type: "string" },
          { key: "clientId", value: config.oauth2?.clientId ?? "", type: "string" },
          { key: "clientSecret", value: config.oauth2?.clientSecret ?? "", type: "string" },
          { key: "scope", value: config.oauth2?.scope ?? "", type: "string" },
          {
            key: "client_authentication",
            value: config.oauth2?.clientAuth === "basic" ? "header" : "body",
            type: "string",
          },
        ],
      };

    case "digest":
      // Postman's own digest shape. Only the fields Fogo owns are written: the
      // realm, nonce and algorithm come from the server, not from us.
      return {
        type: "digest",
        digest: [
          { key: "username", value: config.username, type: "string" },
          { key: "password", value: config.password, type: "string" },
        ],
      };
    case "apikey":
      return {
        type: "apikey",
        apikey: [
          { key: "key", value: config.apiKeyName, type: "string" },
          { key: "value", value: config.apiKeyValue, type: "string" },
          { key: "in", value: config.apiKeyLocation, type: "string" },
        ],
      };
    default:
      // An explicit opt-out, so a re-import does not inherit anything.
      return { type: "noauth" };
  }
}

function item(request: ExportRequest) {
  return {
    name: request.name,
    request: {
      method: request.method,
      header: rows(request.headers),
      url: url(request),
      auth: auth(request.auth),
      ...(body(request.body) ? { body: body(request.body) } : {}),
      ...(request.description ? { description: request.description } : {}),
    },
  };
}

function folder(source: ExportFolder): unknown {
  return {
    name: source.name,
    item: [...source.requests.map(item), ...source.folders.map(folder)],
  };
}

export const postmanFormat: ExportFormat = {
  id: "postman",
  label: "Postman collection (v2.1)",
  extension: ".postman_collection.json",
  description: "Opens in Postman and in most tools that read its format.",

  render(tree: ExportTree): string {
    return JSON.stringify(
      {
        info: {
          name: tree.name,
          description: tree.description,
          schema: SCHEMA,
        },
        item: [...tree.requests.map(item), ...tree.folders.map(folder)],
        variable: exportableVariables(tree).map((variable) => ({
          key: variable.name,
          value: variable.value,
          type: "string",
          ...(variable.enabled ? {} : { disabled: true }),
        })),
      },
      null,
      2,
    );
  },
};
