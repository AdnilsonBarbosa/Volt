import type { RequestTests } from "./tests/types";

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS";

export const HTTP_METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export type BodyType = "none" | "json" | "text" | "form" | "urlencoded";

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
  raw: string;
  form: KeyValue[];
}

export type AuthType = "none" | "inherit" | "basic" | "bearer" | "apikey";

export type ApiKeyLocation = "header" | "query";

export interface AuthConfig {
  type: AuthType;
  username: string;
  /** Blank in storage when the real value lives in the OS credential vault. */
  password: string;
  token: string;
  apiKeyName: string;
  apiKeyValue: string;
  apiKeyLocation: ApiKeyLocation;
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
