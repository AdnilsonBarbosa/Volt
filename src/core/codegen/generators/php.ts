import { buildQuery, phpBody, quoteSingle } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/** PHP with the cURL extension, which needs no packages installed. */
export const phpCurlGenerator: CodeGenerator = {
  id: "php-curl",
  label: "cURL",
  group: "PHP",
  extension: ".php",
  language: "php",

  generate(request: NormalizedRequest): string {
    const lines: string[] = ["<?php", "", "$curl = curl_init();", ""];

    const options: string[] = [
      `    CURLOPT_URL => ${quoteSingle(request.fullUrl)},`,
      "    CURLOPT_RETURNTRANSFER => true,",
      "    CURLOPT_TIMEOUT => 30,",
      `    CURLOPT_CUSTOMREQUEST => ${quoteSingle(request.method)},`,
    ];

    if (request.headers.length > 0) {
      const headers = request.headers
        .map((h) => `        ${quoteSingle(`${h.name}: ${h.value}`)},`)
        .join("\n");
      options.push(`    CURLOPT_HTTPHEADER => [\n${headers}\n    ],`);
    }

    switch (request.body.kind) {
      case "json":
      case "text":
        lines.push(`$body = ${phpBody(request.body.raw)};`, "");
        options.push("    CURLOPT_POSTFIELDS => $body,");
        break;

      case "urlencoded":
        options.push(`    CURLOPT_POSTFIELDS => ${quoteSingle(buildQuery(request.body.fields))},`);
        break;

      case "form": {
        // An array of fields makes cURL build the multipart body itself.
        const fields = request.body.fields
          .map((f) =>
            f.file
              ? // CURLFile is how cURL attaches a real file rather than the
                // path as text.
                `    ${quoteSingle(f.name)} => new CURLFile(${quoteSingle(f.value)}),`
              : `    ${quoteSingle(f.name)} => ${quoteSingle(f.value)},`,
          )
          .join("\n");
        lines.push(`$fields = [\n${fields}\n];`, "");
        options.push("    CURLOPT_POSTFIELDS => $fields,");
        break;
      }

      default:
        break;
    }

    lines.push(`curl_setopt_array($curl, [\n${options.join("\n")}\n]);`, "");
    lines.push("$response = curl_exec($curl);");
    lines.push("$status = curl_getinfo($curl, CURLINFO_HTTP_CODE);");
    lines.push("$error = curl_error($curl);");
    lines.push("curl_close($curl);", "");
    lines.push("if ($error) {");
    lines.push('    throw new RuntimeException("Request failed: $error");');
    lines.push("}", "");
    lines.push("echo $status . PHP_EOL;");
    lines.push("echo $response . PHP_EOL;");

    return lines.join("\n");
  },
};
