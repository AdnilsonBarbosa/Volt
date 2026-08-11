import { buildQuery, quoteSingle } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/** `{ "Accept": "application/json" }` across several lines. */
function headerObject(request: NormalizedRequest, indent: string): string {
  if (request.headers.length === 0) return "{}";
  const entries = request.headers
    .map((h) => `${indent}  ${quoteSingle(h.name)}: ${quoteSingle(h.value)},`)
    .join("\n");
  return `{\n${entries}\n${indent}}`;
}

/**
 * The body expression.
 *
 * A JSON body that parsed becomes `JSON.stringify({...})` with a real object
 * literal, which is what a developer would write by hand — and stays valid when
 * they edit it.
 */
function bodyExpression(request: NormalizedRequest, indent: string): string | null {
  switch (request.body.kind) {
    case "json":
      if (request.body.json !== undefined) {
        const literal = JSON.stringify(request.body.json, null, 2)
          .split("\n")
          .map((line, index) => (index === 0 ? line : indent + line))
          .join("\n");
        return `JSON.stringify(${literal})`;
      }
      // Not parseable (it holds {{variables}}), so send it verbatim.
      return quoteSingle(request.body.raw);

    case "text":
      return quoteSingle(request.body.raw);

    case "urlencoded":
      return `new URLSearchParams({\n${request.body.fields
        .map((f) => `${indent}  ${quoteSingle(f.name)}: ${quoteSingle(f.value)},`)
        .join("\n")}\n${indent}})`;

    case "form": {
      // FormData has to be built before the call.
      return "form";
    }

    default:
      return null;
  }
}

function formDataSetup(request: NormalizedRequest): string {
  if (request.body.kind !== "form") return "";

  // A browser cannot read a path from disk — a file has to come from an
  // <input type="file">. Saying so is more useful than emitting code that
  // would silently upload the path as a string.
  const lines = request.body.fields.map((f) =>
    f.file
      ? `// Pick ${f.value} with <input type="file"> — a browser cannot read a path.\n` +
        `form.append(${quoteSingle(f.name)}, fileInput.files[0]);`
      : `form.append(${quoteSingle(f.name)}, ${quoteSingle(f.value)});`,
  );
  return `const form = new FormData();\n${lines.join("\n")}\n\n`;
}

/**
 * The browser Fetch API.
 *
 * `Content-Type` is dropped for multipart because the browser must set it
 * itself — it needs to append the boundary, and overriding it is the single
 * most common reason a hand-written upload fails.
 */
export const fetchGenerator: CodeGenerator = {
  id: "fetch",
  label: "Fetch",
  group: "JavaScript",
  extension: ".js",
  language: "javascript",

  generate(request: NormalizedRequest): string {
    const headers =
      request.body.kind === "form"
        ? { ...request, headers: request.headers.filter((h) => h.name.toLowerCase() !== "content-type") }
        : request;

    const body = bodyExpression(request, "  ");
    const options = [`  method: ${quoteSingle(request.method)},`];

    if (headers.headers.length > 0) {
      options.push(`  headers: ${headerObject(headers, "  ")},`);
    }
    if (body !== null) options.push(`  body: ${body},`);

    return (
      formDataSetup(request) +
      `const response = await fetch(${quoteSingle(request.fullUrl)}, {\n` +
      `${options.join("\n")}\n});\n\n` +
      `if (!response.ok) {\n` +
      `  throw new Error(\`Request failed with \${response.status}\`);\n` +
      `}\n\n` +
      `const data = await response.json();\n` +
      `console.log(data);`
    );
  },
};

/** Node.js with axios. */
export const axiosGenerator: CodeGenerator = {
  id: "axios",
  label: "Axios",
  group: "JavaScript",
  extension: ".js",
  language: "javascript",

  generate(request: NormalizedRequest): string {
    const config = [
      `  method: ${quoteSingle(request.method.toLowerCase())},`,
      `  url: ${quoteSingle(request.url)},`,
    ];

    if (request.params.length > 0) {
      const entries = request.params
        .map((p) => `    ${quoteSingle(p.name)}: ${quoteSingle(p.value)},`)
        .join("\n");
      config.push(`  params: {\n${entries}\n  },`);
    }

    const headers =
      request.body.kind === "form"
        ? request.headers.filter((h) => h.name.toLowerCase() !== "content-type")
        : request.headers;

    if (headers.length > 0) {
      const entries = headers
        .map((h) => `    ${quoteSingle(h.name)}: ${quoteSingle(h.value)},`)
        .join("\n");
      config.push(`  headers: {\n${entries}\n  },`);
    }

    switch (request.body.kind) {
      case "json":
        if (request.body.json !== undefined) {
          const literal = JSON.stringify(request.body.json, null, 2)
            .split("\n")
            .map((line, index) => (index === 0 ? line : `  ${line}`))
            .join("\n");
          config.push(`  data: ${literal},`);
        } else {
          config.push(`  data: ${quoteSingle(request.body.raw)},`);
        }
        break;
      case "text":
        config.push(`  data: ${quoteSingle(request.body.raw)},`);
        break;
      case "urlencoded":
        config.push(
          `  data: new URLSearchParams({\n${request.body.fields
            .map((f) => `    ${quoteSingle(f.name)}: ${quoteSingle(f.value)},`)
            .join("\n")}\n  }),`,
        );
        break;
      case "form":
        config.push("  data: form,");
        break;
      default:
        break;
    }

    // Node, so a file can be streamed straight off disk.
    const hasFile = request.body.kind === "form" && request.body.fields.some((f) => f.file);
    const setup =
      request.body.kind === "form"
        ? `const FormData = require('form-data');\n` +
          (hasFile ? `const fs = require('fs');\n` : "") +
          `const form = new FormData();\n` +
          request.body.fields
            .map((f) =>
              f.file
                ? `form.append(${quoteSingle(f.name)}, fs.createReadStream(${quoteSingle(f.value)}));`
                : `form.append(${quoteSingle(f.name)}, ${quoteSingle(f.value)});`,
            )
            .join("\n") +
          "\n\n"
        : "";

    return (
      `const axios = require('axios');\n\n` +
      setup +
      `const response = await axios({\n${config.join("\n")}\n});\n\n` +
      `console.log(response.data);`
    );
  },
};

export { buildQuery };
