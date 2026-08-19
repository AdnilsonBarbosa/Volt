import { buildQuery, quoteShell } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/**
 * cURL.
 *
 * Written multi-line with continuations, the way documentation shows it, and
 * the way our own importer reads it back.
 */
export const curlGenerator: CodeGenerator = {
  id: "curl",
  label: "cURL",
  group: "Shell",
  extension: ".sh",
  language: "bash",

  generate(request: NormalizedRequest): string {
    const parts: string[] = [`curl -X ${request.method} ${quoteShell(request.fullUrl)}`];

    // Digest never became a header — it cannot be, without the server's nonce.
    // cURL does the challenge-response itself, which is exactly what Fogo did.
    if (request.auth.kind === "digest") {
      parts.push(
        `  --digest --user ${quoteShell(`${request.auth.username ?? ""}:${request.auth.password ?? ""}`)}`,
      );
    }

    for (const header of request.headers) {
      parts.push(`  -H ${quoteShell(`${header.name}: ${header.value}`)}`);
    }

    switch (request.body.kind) {
      case "json":
      case "text":
        parts.push(`  -d ${quoteShell(request.body.raw)}`);
        break;
      case "urlencoded":
        parts.push(`  -d ${quoteShell(buildQuery(request.body.fields))}`);
        break;
      case "form":
        for (const field of request.body.fields) {
          // `@path` is how cURL attaches a file rather than sending the path
          // as a literal string.
          const value = field.file ? `${field.name}=@${field.value}` : `${field.name}=${field.value}`;
          parts.push(`  -F ${quoteShell(value)}`);
        }
        break;
      default:
        break;
    }

    return parts.join(" \\\n");
  },
};
