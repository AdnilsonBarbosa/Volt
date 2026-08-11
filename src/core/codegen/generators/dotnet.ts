import { buildQuery, csharpBody, quoteDouble } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/**
 * C# `HttpClient`.
 *
 * Content headers such as `Content-Type` belong on the content object in .NET,
 * not on the request — putting them on the request throws at runtime, which is
 * the classic trap when adapting a snippet from another language.
 */
export const csharpHttpClientGenerator: CodeGenerator = {
  id: "csharp-httpclient",
  label: "HttpClient",
  group: "C#",
  extension: ".cs",
  language: "csharp",

  generate(request: NormalizedRequest): string {
    const contentHeaders = request.headers.filter((h) =>
      h.name.toLowerCase().startsWith("content-"),
    );
    const requestHeaders = request.headers.filter(
      (h) => !h.name.toLowerCase().startsWith("content-"),
    );

    const usesFiles =
      request.body.kind === "form" && request.body.fields.some((field) => field.file);

    const lines: string[] = [
      "using System;",
      "using System.Collections.Generic;",
      ...(usesFiles ? ["using System.IO;"] : []),
      "using System.Net.Http;",
      "using System.Text;",
      "using System.Threading.Tasks;",
      "",
      "class Program",
      "{",
      "    static async Task Main()",
      "    {",
      "        using var client = new HttpClient();",
      "",
      `        var request = new HttpRequestMessage(new HttpMethod(${quoteDouble(request.method)}), ${quoteDouble(request.fullUrl)});`,
    ];

    for (const header of requestHeaders) {
      lines.push(
        `        request.Headers.TryAddWithoutValidation(${quoteDouble(header.name)}, ${quoteDouble(header.value)});`,
      );
    }

    const contentType = contentHeaders.find((h) => h.name.toLowerCase() === "content-type")?.value;

    switch (request.body.kind) {
      case "json":
      case "text": {
        const mediaType = contentType?.split(";")[0].trim() ?? "text/plain";
        lines.push("");
        lines.push(`        var body = ${csharpBody(request.body.raw)};`);
        lines.push(
          `        request.Content = new StringContent(body, Encoding.UTF8, ${quoteDouble(mediaType)});`,
        );
        break;
      }

      case "urlencoded":
        lines.push("");
        lines.push("        var form = new Dictionary<string, string>");
        lines.push("        {");
        for (const field of request.body.fields) {
          lines.push(`            [${quoteDouble(field.name)}] = ${quoteDouble(field.value)},`);
        }
        lines.push("        };");
        lines.push("        request.Content = new FormUrlEncodedContent(form);");
        break;

      case "form":
        lines.push("");
        lines.push("        var content = new MultipartFormDataContent();");
        for (const field of request.body.fields) {
          if (field.file) {
            lines.push(
              `        var stream = File.OpenRead(${quoteDouble(field.value)});`,
              `        content.Add(new StreamContent(stream), ${quoteDouble(field.name)}, Path.GetFileName(${quoteDouble(field.value)}));`,
            );
          } else {
            lines.push(
              `        content.Add(new StringContent(${quoteDouble(field.value)}), ${quoteDouble(field.name)});`,
            );
          }
        }
        lines.push("        request.Content = content;");
        break;

      default:
        break;
    }

    lines.push(
      "",
      "        var response = await client.SendAsync(request);",
      "        var text = await response.Content.ReadAsStringAsync();",
      "",
      "        Console.WriteLine((int)response.StatusCode);",
      "        Console.WriteLine(text);",
      "    }",
      "}",
    );

    return lines.join("\n");
  },
};

export { buildQuery };
