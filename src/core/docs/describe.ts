/**
 * Turning a request into the facts a document states about it.
 *
 * Shared by the Markdown and HTML writers so the two cannot drift. What may
 * appear at all is decided by `core/redact.ts`: a `{{variable}}` is a name and
 * is printed, a literal value under a sensitive key is not.
 */
import { generateCode } from "../codegen";
import { emptyAuth, isFileRow, type AuthConfig, type KeyValue, type RequestSpec } from "../types";
import { isTemplate, placeholderAuth, placeholderRows, safeValue } from "../redact";
import { describeAssertion, type RequestTests } from "../tests/types";
import type { ExportRequest } from "../export";

export interface DocRow {
  key: string;
  value: string;
  description: string;
  required: boolean;
}

function rows(list: KeyValue[]): DocRow[] {
  return list
    .filter((row) => row.key.trim() !== "")
    .map((row) => ({
      key: row.key,
      // A reader needs to know the field takes a file; the author's own path
      // is a detail of one machine and means nothing to them.
      value: isFileRow(row) ? "(file)" : safeValue(row.key, row.value),
      description: row.description ?? "",
      // A row switched off is documented as optional rather than hidden: it is
      // usually the interesting one.
      required: row.enabled,
    }));
}

/** One line describing the scheme, never the credential. */
export function describeAuth(auth: AuthConfig): string {
  switch (auth.type) {
    case "basic": {
      const user = safeValue("username", auth.username);
      return user ? `Basic authentication, username \`${user}\`` : "Basic authentication";
    }
    case "digest": {
      const user = safeValue("username", auth.username);
      return user
        ? `Digest authentication, username \`${user}\``
        : "Digest authentication (challenge-response)";
    }
    case "oauth2": {
      const scope = auth.oauth2?.scope?.trim();
      const grant = auth.oauth2?.grant === "password" ? "password" : "client credentials";
      return scope
        ? `OAuth 2.0 (${grant} grant), scope \`${scope}\``
        : `OAuth 2.0 (${grant} grant)`;
    }
    case "bearer":
      return isTemplate(auth.token)
        ? `Bearer token (\`${auth.token}\`)`
        : "Bearer token in the Authorization header";
    case "apikey": {
      const where = auth.apiKeyLocation === "query" ? "query parameter" : "header";
      const name = auth.apiKeyName || "API key";
      return `API key in the ${where} \`${name}\``;
    }
    case "inherit":
      return "Inherited from the collection";
    default:
      return "";
  }
}

export interface DocBody {
  kind: "none" | "json" | "graphql" | "text" | "form" | "urlencoded";
  label: string;
  /** Empty for `none`. For GraphQL this is the query. */
  text: string;
  /** Set for the two form types. */
  rows: DocRow[];
  /** The GraphQL variables document, when there is one. */
  variables?: string;
}

const BODY_LABELS: Record<string, string> = {
  json: "JSON",
  graphql: "GraphQL",
  text: "Text",
  form: "Multipart form",
  urlencoded: "Form URL-encoded",
};

function body(request: ExportRequest): DocBody {
  const { type, raw, form } = request.body;
  if (type === "none") return { kind: "none", label: "None", text: "", rows: [] };

  if (type === "form" || type === "urlencoded") {
    return { kind: type, label: BODY_LABELS[type], text: "", rows: rows(form) };
  }

  if (type === "graphql") {
    // The variables are documented beside the query rather than merged into
    // it: a reader needs to see which inputs the operation takes.
    const variables = (request.body.graphqlVariables ?? "").trim();
    return {
      kind: "graphql",
      label: BODY_LABELS.graphql,
      text: raw,
      rows: [],
      ...(variables === "" ? {} : { variables }),
    };
  }

  return { kind: type, label: BODY_LABELS[type] ?? "Text", text: raw, rows: [] };
}

/**
 * An example call.
 *
 * Documents get shared, pasted into tickets and committed, so every literal
 * credential becomes `YOUR_TOKEN` before the command is generated. Variables
 * are left as `{{name}}`, which is what a reader needs to see anyway.
 */
function example(request: ExportRequest): string {
  const spec: RequestSpec = {
    id: "doc",
    name: request.name,
    method: request.method,
    url: request.url,
    params: placeholderRows(request.params),
    headers: placeholderRows(request.headers),
    body: request.body,
    auth: placeholderAuth(request.auth ?? emptyAuth()),
    timeoutMs: 30000,
    followRedirects: true,
  };

  return generateCode(spec, "curl", { mode: "keep" }).code;
}

export interface DocRequest {
  name: string;
  method: string;
  url: string;
  description: string;
  /** Section anchor, unique within the document. */
  slug: string;
  path: string[];
  params: DocRow[];
  headers: DocRow[];
  body: DocBody;
  auth: string;
  /** What the endpoint is expected to return, in words. */
  expectations: string[];
  example: string;
}

function slugify(text: string, taken: Set<string>): string {
  const base =
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "request";

  let slug = base;
  let n = 2;
  while (taken.has(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  taken.add(slug);
  return slug;
}

function expectations(tests: RequestTests | undefined): string[] {
  if (!tests) return [];
  return tests.assertions
    .filter((assertion) => assertion.enabled)
    .map((assertion) => describeAssertion(assertion));
}

export function describeRequest(
  request: ExportRequest,
  path: string[],
  taken: Set<string>,
): DocRequest {
  return {
    name: request.name,
    method: request.method,
    url: request.url,
    description: request.description ?? "",
    slug: slugify([...path, request.name].join(" "), taken),
    path,
    params: rows(request.params),
    headers: rows(request.headers),
    body: body(request),
    auth: describeAuth(request.auth ?? emptyAuth()),
    expectations: expectations(request.tests),
    example: example(request),
  };
}
