/**
 * The single request model every generator reads.
 *
 * Building this once means the awkward parts — merging auth into headers,
 * deciding a content type, keeping or resolving variables, keeping secrets out
 * — are solved in one place instead of thirteen times with thirteen different
 * bugs.
 */
import type { HttpMethod } from "../types";

export interface NormalizedHeader {
  name: string;
  value: string;
}

export interface NormalizedParam {
  name: string;
  value: string;
}

export type NormalizedBodyKind = "none" | "json" | "text" | "urlencoded" | "form";

export interface NormalizedBody {
  kind: NormalizedBodyKind;
  /** For json and text. */
  raw: string;
  /**
   * For urlencoded and form. `file` marks a value that is a path on disk
   * rather than literal text, so a generator can emit `-F "f=@path"` or the
   * equivalent instead of sending the path as a string.
   */
  fields: { name: string; value: string; file?: boolean }[];
  /** Parsed JSON, when the body is valid JSON — lets generators emit literals. */
  json?: unknown;
}

export interface NormalizedAuth {
  /**
   * `digest` is the one kind that produces no header. It is computed against a
   * nonce the server issues, so a generator either expresses it as its client
   * library's own digest option or cannot express it at all.
   */
  kind: "none" | "basic" | "bearer" | "apikey" | "digest";
  username?: string;
  password?: string;
  token?: string;
  apiKeyName?: string;
  apiKeyValue?: string;
  apiKeyLocation?: "header" | "query";
}

export interface NormalizedRequest {
  method: HttpMethod;
  /** Without the query string; `params` carries that. */
  url: string;
  /** The full URL including the query string, for languages that want it whole. */
  fullUrl: string;
  params: NormalizedParam[];
  headers: NormalizedHeader[];
  body: NormalizedBody;
  auth: NormalizedAuth;
  contentType: string | null;
  /** A file-safe name derived from the request, e.g. `create-user`. */
  slug: string;
  /** True when a secret was replaced by a placeholder. */
  containsSecretPlaceholder: boolean;
  /** Placeholder names that were substituted in, e.g. `YOUR_TOKEN`. */
  placeholders: string[];
}

export interface GeneratedCode {
  code: string;
  /** File extension including the dot, e.g. `.py`. */
  extension: string;
  /** Highlighting hint for the preview. */
  language: string;
}

export interface CodeGenerator {
  id: string;
  /** Shown in the language selector. */
  label: string;
  /** Groups entries, e.g. "Java", "JavaScript". */
  group: string;
  extension: string;
  /** Token used by the preview highlighter. */
  language: string;
  generate(request: NormalizedRequest): string;
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Indents every line but the first, for embedding in a call chain. */
export function indentLines(text: string, indent: string): string {
  return text
    .split("\n")
    .map((line, index) => (index === 0 || line === "" ? line : indent + line))
    .join("\n");
}

/** Joins non-empty lines, dropping the blanks callers leave behind. */
export function lines(...parts: (string | false | null | undefined)[]): string {
  return parts.filter((part): part is string => typeof part === "string").join("\n");
}

/**
 * True when a header is one the HTTP library sets on its own.
 *
 * Emitting `Content-Length` by hand produces code that breaks the moment the
 * body changes, and most clients refuse to let you set `Host` anyway.
 */
export function isAutomaticHeader(name: string): boolean {
  return ["content-length", "host", "connection"].includes(name.trim().toLowerCase());
}
