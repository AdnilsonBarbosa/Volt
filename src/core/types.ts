import type { RequestTests } from "./tests/types";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export const HTTP_METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export type BodyType = "none" | "json" | "graphql" | "text" | "form" | "urlencoded";

/**
 * A form row holds either typed text or a file from disk.
 *
 * Absent means text — the overwhelming majority of rows, and what every row
 * written before uploads existed is.
 */
export type RowKind = "text" | "file";

export interface KeyValue {
  id: string;
  key: string;
  /** For a file row this is the absolute path, not the contents. */
  value: string;
  description?: string;
  enabled: boolean;
  kind?: RowKind;
}

export const isFileRow = (row: KeyValue): boolean => row.kind === "file";

/** The last path segment, for showing a file without its directories. */
export function fileName(path: string): string {
  const cleaned = path.replace(/[\\/]+$/, "");
  const cut = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  return cut === -1 ? cleaned : cleaned.slice(cut + 1);
}

export interface BodySpec {
  type: BodyType;
  /** The JSON or text body, and — for a GraphQL body — the query document. */
  raw: string;
  form: KeyValue[];
  /**
   * The GraphQL variables document, as JSON text.
   *
   * The query shares `raw` with the JSON and text bodies so that switching
   * between them keeps whatever was typed, and so every path that already
   * resolves `{{variables}}` in a body covers the query for free. Absent on
   * everything stored before GraphQL existed.
   */
  graphqlVariables?: string;
}

export type AuthType =
  | "none"
  | "inherit"
  | "basic"
  | "bearer"
  | "apikey"
  | "digest"
  | "oauth2";

export type ApiKeyLocation = "header" | "query";

/** How an OAuth 2.0 token is obtained. Mirrors Rust's `oauth::Grant`. */
export type OAuth2Grant = "client_credentials" | "password" | "authorization_code";

/** Where the client id and secret go on the token request. */
export type OAuth2ClientAuth = "body" | "basic";

/**
 * Everything needed to fetch a token — and nothing that comes back from one.
 *
 * The access token itself is deliberately absent: it is fetched, cached and
 * turned into a header entirely in Rust, so it never enters the webview at all.
 */
export interface OAuth2Config {
  grant: OAuth2Grant;
  tokenUrl: string;
  /** Where the browser is sent for the authorization code grant. */
  authUrl: string;
  clientId: string;
  /** Blank in storage when the real value lives in the OS credential vault. */
  clientSecret: string;
  scope: string;
  audience: string;
  clientAuth: OAuth2ClientAuth;
  redirectUri: string;
  pkce: boolean;
  /** What precedes the token in the header. Empty means whatever the server said. */
  headerPrefix: string;
}

export function emptyOAuth2(): OAuth2Config {
  return {
    grant: "client_credentials",
    tokenUrl: "",
    authUrl: "",
    clientId: "",
    clientSecret: "",
    scope: "",
    audience: "",
    clientAuth: "body",
    redirectUri: "",
    pkce: true,
    headerPrefix: "",
  };
}

export interface AuthConfig {
  type: AuthType;
  /** Also the resource owner's username for the OAuth 2.0 password grant. */
  username: string;
  /** Blank in storage when the real value lives in the OS credential vault. */
  password: string;
  token: string;
  apiKeyName: string;
  apiKeyValue: string;
  apiKeyLocation: ApiKeyLocation;
  /** Present whatever the type is, so switching away and back keeps the form. */
  oauth2: OAuth2Config;
}

export function emptyAuth(): AuthConfig {
  return {
    type: "none",
    username: "",
    password: "",
    token: "",
    apiKeyName: "",
    apiKeyValue: "",
    apiKeyLocation: "header",
    oauth2: emptyOAuth2(),
  };
}

export interface RequestSpec {
  id: string;
  name: string;
  method: HttpMethod;
  url: string;
  headers: KeyValue[];
  params: KeyValue[];
  body: BodySpec;
  auth: AuthConfig;
  timeoutMs: number;
  followRedirects: boolean;
  /**
   * Assertions and captures. Absent on a request that has none, which is most
   * of them. The HTTP engine ignores this — tests are evaluated here, against
   * the response, once it arrives.
   */
  tests?: RequestTests;
}

export interface HeaderEntry {
  key: string;
  value: string;
}

export interface ErrorInfo {
  kind: string;
  message: string;
  hint?: string | null;
}

/** Which viewer a response deserves. Mirrors Rust's `BodyKind`. */
export type BodyKind = "text" | "pdf" | "image" | "binary";

export interface HttpResult {
  requestId: string;
  status: number | null;
  statusText: string | null;
  httpVersion: string | null;
  headers: HeaderEntry[];
  /**
   * The body as text. Empty for anything that is not `text`: a binary body
   * decoded as UTF-8 would be corrupted beyond recovery, so those stay in Rust
   * and are fetched as bytes by whichever viewer wants them.
   */
  body: string;
  bodyBytes: number;
  truncated: boolean;
  durationMs: number;
  contentType: string | null;
  finalUrl: string;
  error: ErrorInfo | null;
  /** Absent on results from older builds and from tests. */
  bodyKind?: BodyKind;
  /** The name the server suggested, from `Content-Disposition`. */
  filename?: string | null;
}
