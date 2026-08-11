import { pythonString, quoteSingle } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/** Renders a JSON value as a Python literal, so `true` becomes `True`. */
function pythonLiteral(value: unknown, indent: string): string {
  if (value === null) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return quoteSingle(value);

  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value
      .map((item) => `${indent}    ${pythonLiteral(item, `${indent}    `)},`)
      .join("\n");
    return `[\n${items}\n${indent}]`;
  }

  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const rendered = entries
      .map(([key, item]) => `${indent}    ${quoteSingle(key)}: ${pythonLiteral(item, `${indent}    `)},`)
      .join("\n");
    return `{\n${rendered}\n${indent}}`;
  }

  return "None";
}

function dictionary(pairs: { name: string; value: string }[], indent: string): string {
  if (pairs.length === 0) return "{}";
  const entries = pairs
    .map((pair) => `${indent}    ${quoteSingle(pair.name)}: ${quoteSingle(pair.value)},`)
    .join("\n");
  return `{\n${entries}\n${indent}}`;
}

/**
 * Python with `requests`.
 *
 * Uses the keyword that matches the body: `json=` for JSON (which sets the
 * header and serialises), `data=` for text and forms, `files=` for multipart.
 */
export const pythonRequestsGenerator: CodeGenerator = {
  id: "python-requests",
  label: "requests",
  group: "Python",
  extension: ".py",
  language: "python",

  generate(request: NormalizedRequest): string {
    const lines: string[] = ["import requests", ""];
    const args: string[] = [];

    lines.push(`url = ${quoteSingle(request.url)}`);

    if (request.params.length > 0) {
      lines.push(`params = ${dictionary(request.params, "")}`);
      args.push("params=params");
    }

    // `requests` sets Content-Type itself for json= and files=.
    const skipContentType =
      request.body.kind === "form" ||
      (request.body.kind === "json" && request.body.json !== undefined);
    const headers = skipContentType
      ? request.headers.filter((h) => h.name.toLowerCase() !== "content-type")
      : request.headers;

    if (headers.length > 0) {
      lines.push(`headers = ${dictionary(headers.map((h) => ({ name: h.name, value: h.value })), "")}`);
      args.push("headers=headers");
    }

    switch (request.body.kind) {
      case "json":
        if (request.body.json !== undefined) {
          lines.push(`payload = ${pythonLiteral(request.body.json, "")}`);
          args.push("json=payload");
        } else {
          lines.push(`payload = ${pythonString(request.body.raw)}`);
          args.push("data=payload");
        }
        break;

      case "text":
        lines.push(`payload = ${pythonString(request.body.raw)}`);
        args.push("data=payload");
        break;

      case "urlencoded":
        lines.push(`payload = ${dictionary(request.body.fields, "")}`);
        args.push("data=payload");
        break;

      case "form":
        // `files` with a None filename sends a plain multipart field; a real
        // file is an open handle, which requests streams for us.
        lines.push(
          `files = {\n${request.body.fields
            .map((f) =>
              f.file
                ? `    ${quoteSingle(f.name)}: open(${quoteSingle(f.value)}, "rb"),`
                : `    ${quoteSingle(f.name)}: (None, ${quoteSingle(f.value)}),`,
            )
            .join("\n")}\n}`,
        );
        args.push("files=files");
        break;

      default:
        break;
    }

    lines.push("");
    const call = `requests.${request.method.toLowerCase()}(url${args.length > 0 ? ", " + args.join(", ") : ""})`;
    lines.push(`response = ${call}`);
    lines.push("response.raise_for_status()");
    lines.push("");
    lines.push("print(response.json())");

    return lines.join("\n");
  },
};
