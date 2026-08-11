import { dartString, quoteSingle } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

function headerMap(request: NormalizedRequest, indent: string, skipContentType = false): string {
  const headers = skipContentType
    ? request.headers.filter((h) => h.name.toLowerCase() !== "content-type")
    : request.headers;

  if (headers.length === 0) return "{}";
  const entries = headers
    .map((h) => `${indent}  ${quoteSingle(h.name)}: ${quoteSingle(h.value)},`)
    .join("\n");
  return `{\n${entries}\n${indent}}`;
}

/** Dart with the `http` package. */
export const dartHttpGenerator: CodeGenerator = {
  id: "dart-http",
  label: "http",
  group: "Dart",
  extension: ".dart",
  language: "dart",

  generate(request: NormalizedRequest): string {
    const lines: string[] = [
      "import 'package:http/http.dart' as http;",
      "",
      "Future<void> main() async {",
      `  final url = Uri.parse(${quoteSingle(request.fullUrl)});`,
      "",
    ];

    const method = request.method.toLowerCase();
    const simple = ["get", "post", "put", "patch", "delete", "head"].includes(method);

    if (request.body.kind === "form") {
      // Multipart needs the request object regardless of the method.
      lines.push(`  final request = http.MultipartRequest(${quoteSingle(request.method)}, url);`);
      for (const field of request.body.fields) {
        lines.push(
          `  request.fields[${quoteSingle(field.name)}] = ${quoteSingle(field.value)};`,
        );
      }
      for (const header of request.headers.filter(
        (h) => h.name.toLowerCase() !== "content-type",
      )) {
        lines.push(
          `  request.headers[${quoteSingle(header.name)}] = ${quoteSingle(header.value)};`,
        );
      }
      lines.push(
        "",
        "  final streamed = await request.send();",
        "  final response = await http.Response.fromStream(streamed);",
      );
    } else {
      const args: string[] = ["url"];
      if (request.headers.length > 0) {
        args.push(`headers: ${headerMap(request, "  ")}`);
      }

      switch (request.body.kind) {
        case "json":
        case "text":
          lines.push(`  final body = ${dartString(request.body.raw)};`, "");
          args.push("body: body");
          break;
        case "urlencoded": {
          const entries = request.body.fields
            .map((f) => `    ${quoteSingle(f.name)}: ${quoteSingle(f.value)},`)
            .join("\n");
          lines.push(`  final body = {\n${entries}\n  };`, "");
          args.push("body: body");
          break;
        }
        default:
          break;
      }

      const call = simple
        ? `http.${method}(${args.join(", ")})`
        : `http.Request(${quoteSingle(request.method)}, url)`;

      lines.push(`  final response = await ${call};`);
    }

    lines.push(
      "",
      "  print(response.statusCode);",
      "  print(response.body);",
      "}",
    );

    return lines.join("\n");
  },
};

/** Dart with Dio, the client most Flutter apps reach for. */
export const dioGenerator: CodeGenerator = {
  id: "dart-dio",
  label: "Dio",
  group: "Dart",
  extension: ".dart",
  language: "dart",

  generate(request: NormalizedRequest): string {
    const lines: string[] = [
      "import 'package:dio/dio.dart';",
      "",
      "Future<void> main() async {",
      "  final dio = Dio();",
      "",
    ];

    const options: string[] = [`      method: ${quoteSingle(request.method)},`];
    if (request.headers.length > 0) {
      options.push(`      headers: ${headerMap(request, "      ", request.body.kind === "form")},`);
    }

    const args: string[] = [quoteSingle(request.url)];

    if (request.params.length > 0) {
      const entries = request.params
        .map((p) => `      ${quoteSingle(p.name)}: ${quoteSingle(p.value)},`)
        .join("\n");
      args.push(`queryParameters: {\n${entries}\n    }`);
    }

    switch (request.body.kind) {
      case "json":
      case "text":
        lines.push(`  final body = ${dartString(request.body.raw)};`, "");
        args.push("data: body");
        break;

      case "urlencoded": {
        const entries = request.body.fields
          .map((f) => `    ${quoteSingle(f.name)}: ${quoteSingle(f.value)},`)
          .join("\n");
        lines.push(`  final body = {\n${entries}\n  };`, "");
        args.push("data: body");
        break;
      }

      case "form": {
        const entries = request.body.fields
          .map((f) =>
            f.file
              ? `    ${quoteSingle(f.name)}: await MultipartFile.fromFile(${quoteSingle(f.value)}),`
              : `    ${quoteSingle(f.name)}: ${quoteSingle(f.value)},`,
          )
          .join("\n");
        lines.push(`  final body = FormData.fromMap({\n${entries}\n  });`, "");
        args.push("data: body");
        break;
      }

      default:
        break;
    }

    args.push(`options: Options(\n${options.join("\n")}\n    )`);

    lines.push(
      `  final response = await dio.request(\n    ${args.join(",\n    ")},\n  );`,
      "",
      "  print(response.statusCode);",
      "  print(response.data);",
      "}",
    );

    return lines.join("\n");
  },
};
