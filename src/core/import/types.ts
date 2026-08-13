/**
 * The shape every importer produces.
 *
 * Importers never touch storage. They parse text into this neutral tree, the
 * UI shows it as a preview, and only on confirmation does the service write it.
 * That separation is what makes "show before importing" possible, and what
 * keeps a malformed file from half-populating the sidebar.
 */
import type { BodySpec, AuthConfig, HttpMethod, KeyValue } from "../types";
import type { RequestTests } from "../tests/types";

export type ImportFormat =
  | "curl"
  | "code"
  | "volt"
  | "postman-collection"
  | "postman-environment"
  | "openapi"
  | "swagger"
  | "unknown";

export const FORMAT_LABELS: Record<ImportFormat, string> = {
  curl: "cURL command",
  code: "Code snippet",
  volt: "Volt collection",
  "postman-collection": "Postman collection",
  "postman-environment": "Postman environment",
  openapi: "OpenAPI 3",
  swagger: "Swagger 2.0",
  unknown: "Unrecognised",
};

/** A request as parsed, before it is given database ids. */
export interface ImportedRequest {
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  auth: AuthConfig;
  /** Only Volt's own format carries assertions and captures. */
  tests?: RequestTests;
  description?: string;
}

/** A folder, which may hold further folders. */
export interface ImportedFolder {
  name: string;
  folders: ImportedFolder[];
  requests: ImportedRequest[];
}

export interface ImportedCollection {
  name: string;
  description: string;
  folders: ImportedFolder[];
  requests: ImportedRequest[];
  /**
   * The collection's own variables.
   *
   * Postman's collection-level `variable` array and OpenAPI's server URL are
   * both properties of the collection, not environments you pick between. They
   * go onto the collection so an imported collection sends straight away —
   * which is what Postman and Bruno do, and what an import that lands in an
   * environment nobody selected does not.
   */
  variables?: ImportedVariable[];
}

export interface ImportedVariable {
  name: string;
  value: string;
  enabled: boolean;
  /** Suggested by the importer when the name looks like a credential. */
  secret: boolean;
}

export interface ImportedEnvironment {
  name: string;
  variables: ImportedVariable[];
}

/**
 * Something the importer could not carry over.
 *
 * Warnings are never silent: an unconvertible script or an unsupported auth
 * scheme is reported so the user knows what to redo by hand.
 */
export interface ImportWarning {
  /** Where it happened, e.g. "Users / Create user". */
  scope: string;
  message: string;
}

export interface ImportResult {
  format: ImportFormat;
  collections: ImportedCollection[];
  environments: ImportedEnvironment[];
  warnings: ImportWarning[];
}

export function emptyResult(format: ImportFormat): ImportResult {
  return { format, collections: [], environments: [], warnings: [] };
}

/** Thrown when a file cannot be parsed at all. */
export class ImportError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message);
    this.name = "ImportError";
  }
}

export interface Importer {
  format: ImportFormat;
  /** Confidence from 0 to 1 that this importer can handle the input. */
  detect(input: DetectInput): number;
  parse(input: DetectInput): ImportResult;
}

export interface DetectInput {
  text: string;
  /** Present when the content came from a file. */
  fileName?: string;
  /** Parsed once and shared, so each importer does not re-parse the JSON. */
  json?: unknown;
}

// ---------------------------------------------------------------------------
// Counting, for the preview and the report
// ---------------------------------------------------------------------------

export interface ImportCounts {
  collections: number;
  folders: number;
  requests: number;
  variables: number;
}

export function countResult(result: ImportResult): ImportCounts {
  let folders = 0;
  let requests = 0;

  const walk = (folder: ImportedFolder) => {
    folders += 1;
    requests += folder.requests.length;
    folder.folders.forEach(walk);
  };

  for (const collection of result.collections) {
    requests += collection.requests.length;
    collection.folders.forEach(walk);
  }

  return {
    collections: result.collections.length,
    folders,
    requests,
    variables:
      result.environments.reduce((sum, e) => sum + e.variables.length, 0) +
      result.collections.reduce((sum, c) => sum + (c.variables?.length ?? 0), 0),
  };
}

/** Names that suggest a value should be stored as a secret. */
const SENSITIVE_NAME = /(token|password|passwd|secret|api[-_]?key|authorization|credential|private[-_]?key|session)/i;

export function looksSensitive(name: string): boolean {
  return SENSITIVE_NAME.test(name);
}
