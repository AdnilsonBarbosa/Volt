import { buildQuery, goBody, quoteDouble } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/** Go with `net/http`, no third-party packages. */
export const goHttpGenerator: CodeGenerator = {
  id: "go-http",
  label: "net/http",
  group: "Go",
  extension: ".go",
  language: "go",

  generate(request: NormalizedRequest): string {
    const imports = new Set(["fmt", "io", "net/http", "time"]);
    const setup: string[] = [];
    let bodyArgument = "nil";

    switch (request.body.kind) {
      case "json":
      case "text":
        imports.add("strings");
        setup.push(`\tbody := ${goBody(request.body.raw)}`);
        bodyArgument = "strings.NewReader(body)";
        break;

      case "urlencoded":
        imports.add("strings");
        setup.push(`\tbody := ${quoteDouble(buildQuery(request.body.fields))}`);
        bodyArgument = "strings.NewReader(body)";
        break;

      case "form": {
        imports.add("bytes");
        imports.add("mime/multipart");
        setup.push("\tvar buffer bytes.Buffer");
        setup.push("\twriter := multipart.NewWriter(&buffer)");
        for (const field of request.body.fields) {
          if (field.file) {
            imports.add("io");
            imports.add("os");
            imports.add("path/filepath");
            const path = quoteDouble(field.value);
            setup.push(
              `\tfile, err := os.Open(${path})`,
              "\tif err != nil {",
              "\t\tpanic(err)",
              "\t}",
              "\tdefer file.Close()",
              `\tpart, err := writer.CreateFormFile(${quoteDouble(field.name)}, filepath.Base(${path}))`,
              "\tif err != nil {",
              "\t\tpanic(err)",
              "\t}",
              "\tif _, err := io.Copy(part, file); err != nil {",
              "\t\tpanic(err)",
              "\t}",
            );
          } else {
            setup.push(
              `\tif err := writer.WriteField(${quoteDouble(field.name)}, ${quoteDouble(field.value)}); err != nil {`,
              "\t\tpanic(err)",
              "\t}",
            );
          }
        }
        setup.push("\tif err := writer.Close(); err != nil {", "\t\tpanic(err)", "\t}");
        bodyArgument = "&buffer";
        break;
      }

      default:
        break;
    }

    const importBlock = [...imports]
      .sort()
      .map((name) => `\t"${name}"`)
      .join("\n");

    const headerLines = request.headers
      // multipart's Content-Type carries a generated boundary.
      .filter((h) => !(request.body.kind === "form" && h.name.toLowerCase() === "content-type"))
      .map((h) => `\treq.Header.Set(${quoteDouble(h.name)}, ${quoteDouble(h.value)})`);

    if (request.body.kind === "form") {
      headerLines.push('\treq.Header.Set("Content-Type", writer.FormDataContentType())');
    }

    return [
      "package main",
      "",
      `import (\n${importBlock}\n)`,
      "",
      "func main() {",
      ...(setup.length > 0 ? [...setup, ""] : []),
      `\treq, err := http.NewRequest(${quoteDouble(request.method)}, ${quoteDouble(request.fullUrl)}, ${bodyArgument})`,
      "\tif err != nil {",
      "\t\tpanic(err)",
      "\t}",
      "",
      ...(headerLines.length > 0 ? [...headerLines, ""] : []),
      "\tclient := &http.Client{Timeout: 30 * time.Second}",
      "\tresp, err := client.Do(req)",
      "\tif err != nil {",
      "\t\tpanic(err)",
      "\t}",
      "\tdefer resp.Body.Close()",
      "",
      "\tdata, err := io.ReadAll(resp.Body)",
      "\tif err != nil {",
      "\t\tpanic(err)",
      "\t}",
      "",
      "\tfmt.Println(resp.StatusCode)",
      "\tfmt.Println(string(data))",
      "}",
    ].join("\n");
  },
};
