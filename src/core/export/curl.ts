/**
 * A shell script of cURL commands.
 *
 * Reuses the cURL generator, so an exported command is identical to the one the
 * Code panel shows — one implementation, one set of escaping rules.
 *
 * A script is a handout, not a backup: literal credentials become
 * `YOUR_TOKEN`-style placeholders. Use the Volt format to back a collection up.
 */
import { generateCode } from "../codegen";
import { hasLiteralCredentials, placeholderAuth, placeholderRows } from "../redact";
import { emptyAuth, type RequestSpec } from "../types";
import { allRequests, exportableVariables, type ExportFormat, type ExportTree } from "./index";

/** Turns an exported request back into the shape the generator reads. */
function toSpec(request: {
  name: string;
  method: RequestSpec["method"];
  url: string;
  params: RequestSpec["params"];
  headers: RequestSpec["headers"];
  body: RequestSpec["body"];
  auth?: RequestSpec["auth"];
}): RequestSpec {
  return {
    id: "export",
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
}

export const curlFormat: ExportFormat = {
  id: "curl",
  label: "cURL commands",
  extension: ".sh",
  description: "A shell script — one command per request, ready to run or paste.",

  render(tree: ExportTree): string {
    const lines: string[] = [
      "#!/usr/bin/env bash",
      "#",
      `# ${tree.name}`,
      ...(tree.description ? tree.description.split("\n").map((line) => `# ${line}`) : []),
      "#",
      "# Exported from Volt.",
    ];

    const variables = exportableVariables(tree).filter((v) => v.enabled && v.name !== "");
    if (variables.length > 0) {
      lines.push(
        "#",
        "# This collection uses variables. Set them before running:",
        ...variables.map((v) => `#   ${v.name}=${v.value === "" ? "<value>" : v.value}`),
        "#",
        "# Secret values are not exported.",
      );
    }

    const entries = allRequests(tree);
    const redacted = entries.some(({ request }) =>
      hasLiteralCredentials(
        [...request.headers, ...request.params],
        request.auth ?? { ...emptyAuth() },
      ),
    );

    if (redacted) {
      lines.push(
        "#",
        "# Credentials written directly into a header or parameter were replaced",
        "# with YOUR_-style placeholders. Fill them in before running.",
      );
    }

    lines.push("", "set -euo pipefail", "");

    for (const { request, path } of entries) {
      const location = path.length > 0 ? `${path.join(" / ")} / ` : "";
      lines.push(`# ${location}${request.name}`);

      // Variables are kept as written; the header above says what to set.
      const { code } = generateCode(toSpec(request), "curl", { mode: "keep" });
      lines.push(code, "");
    }

    return lines.join("\n");
  },
};
