import { buildQuery, javaBody, quoteDouble } from "../escape";
import type { CodeGenerator, NormalizedRequest } from "../types";

/** The body publisher plus any setup lines it needs. */
function bodyPublisher(request: NormalizedRequest): { setup: string[]; publisher: string } {
  switch (request.body.kind) {
    case "json":
    case "text":
      return {
        setup: [`String body = ${javaBody(request.body.raw, "        ")};`],
        publisher: "HttpRequest.BodyPublishers.ofString(body)",
      };

    case "urlencoded":
      return {
        setup: [`String body = ${quoteDouble(buildQuery(request.body.fields))};`],
        publisher: "HttpRequest.BodyPublishers.ofString(body)",
      };

    case "form": {
      // HttpClient has no multipart support, so the body is assembled by hand.
      const boundary = "VoltBoundary";
      const hasFile = request.body.fields.some((f) => f.file);

      // A file is bytes, and bytes do not survive a StringBuilder. When one is
      // attached the whole body is built as a byte stream instead — the text
      // form stays for the common case because it reads far better.
      if (hasFile) {
        const parts = request.body.fields
          .map((f) => {
            const header =
              `        body.writeBytes(("--${boundary}\\r\\n"\n` +
              `            + "Content-Disposition: form-data; name=\\"${f.name}\\""`;

            if (!f.file) {
              return (
                `${header}\n` +
                `            + "\\r\\n\\r\\n" + ${quoteDouble(f.value)} + "\\r\\n").getBytes(StandardCharsets.UTF_8));`
              );
            }

            return (
              `        Path path = Path.of(${quoteDouble(f.value)});\n` +
              `${header}\n` +
              `            + "; filename=\\"" + path.getFileName() + "\\"\\r\\n"\n` +
              `            + "Content-Type: application/octet-stream\\r\\n\\r\\n").getBytes(StandardCharsets.UTF_8));\n` +
              `        body.writeBytes(Files.readAllBytes(path));\n` +
              `        body.writeBytes("\\r\\n".getBytes(StandardCharsets.UTF_8));`
            );
          })
          .join("\n");

        return {
          setup: [
            "ByteArrayOutputStream body = new ByteArrayOutputStream();",
            parts,
            `        body.writeBytes("--${boundary}--\\r\\n".getBytes(StandardCharsets.UTF_8));`,
          ],
          publisher: "HttpRequest.BodyPublishers.ofByteArray(body.toByteArray())",
        };
      }

      const parts = request.body.fields
        .map(
          (f) =>
            `        body.append("--${boundary}\\r\\n")\n` +
            `            .append("Content-Disposition: form-data; name=\\"${f.name}\\"\\r\\n\\r\\n")\n` +
            `            .append(${quoteDouble(f.value)}).append("\\r\\n");`,
        )
        .join("\n");

      return {
        setup: [
          "StringBuilder body = new StringBuilder();",
          parts,
          `        body.append("--${boundary}--\\r\\n");`,
        ],
        publisher: "HttpRequest.BodyPublishers.ofString(body.toString())",
      };
    }

    default:
      return { setup: [], publisher: "HttpRequest.BodyPublishers.noBody()" };
  }
}

/**
 * Java 11+ `HttpClient`.
 *
 * Emitted as a runnable class rather than a fragment: the imports and the
 * `main` are the part people most often get wrong when adapting a snippet.
 */
export const javaHttpClientGenerator: CodeGenerator = {
  id: "java-httpclient",
  label: "HttpClient",
  group: "Java",
  extension: ".java",
  language: "java",

  generate(request: NormalizedRequest): string {
    const { setup, publisher } = bodyPublisher(request);
    const isMultipart = request.body.kind === "form";

    const headerCalls = request.headers
      .filter((h) => !(isMultipart && h.name.toLowerCase() === "content-type"))
      .map((h) => `            .header(${quoteDouble(h.name)}, ${quoteDouble(h.value)})`);

    if (isMultipart) {
      headerCalls.push(
        `            .header("Content-Type", "multipart/form-data; boundary=VoltBoundary")`,
      );
    }

    // An attached file makes the body a byte stream, which needs three more.
    const usesFiles =
      request.body.kind === "form" && request.body.fields.some((field) => field.file);

    return [
      ...(usesFiles ? ["import java.io.ByteArrayOutputStream;"] : []),
      "import java.net.URI;",
      "import java.net.http.HttpClient;",
      "import java.net.http.HttpRequest;",
      "import java.net.http.HttpResponse;",
      ...(usesFiles
        ? [
            "import java.nio.charset.StandardCharsets;",
            "import java.nio.file.Files;",
            "import java.nio.file.Path;",
          ]
        : []),
      "import java.time.Duration;",
      "",
      "public class Main {",
      "    public static void main(String[] args) throws Exception {",
      "        HttpClient client = HttpClient.newBuilder()",
      "            .connectTimeout(Duration.ofSeconds(30))",
      "            .build();",
      "",
      ...(setup.length > 0 ? [`        ${setup.join("\n")}`, ""] : []),
      "        HttpRequest request = HttpRequest.newBuilder()",
      `            .uri(URI.create(${quoteDouble(request.fullUrl)}))`,
      ...headerCalls,
      `            .method(${quoteDouble(request.method)}, ${publisher})`,
      "            .build();",
      "",
      "        HttpResponse<String> response = client.send(",
      "            request, HttpResponse.BodyHandlers.ofString());",
      "",
      "        System.out.println(response.statusCode());",
      "        System.out.println(response.body());",
      "    }",
      "}",
    ].join("\n");
  },
};

/**
 * Body handling shared by the two Spring clients.
 *
 * Multipart is expressed as a `MultiValueMap`, which is what Spring's encoders
 * expect; the `Content-Type` is left to the framework so it can add a boundary.
 */
function springBody(request: NormalizedRequest): {
  imports: string[];
  setup: string[];
  argument: string | null;
} {
  switch (request.body.kind) {
    case "json":
    case "text":
      return {
        imports: [],
        setup: [`        String body = ${javaBody(request.body.raw, "            ")};`, ""],
        argument: "body",
      };

    case "urlencoded":
      return {
        imports: [],
        setup: [`        String body = ${quoteDouble(buildQuery(request.body.fields))};`, ""],
        argument: "body",
      };

    case "form": {
      const entries = request.body.fields.map((f) =>
        f.file
          ? `        body.add(${quoteDouble(f.name)}, new FileSystemResource(${quoteDouble(f.value)}));`
          : `        body.add(${quoteDouble(f.name)}, ${quoteDouble(f.value)});`,
      );
      const usesFiles = request.body.fields.some((f) => f.file);
      return {
        imports: [
          ...(usesFiles ? ["import org.springframework.core.io.FileSystemResource;"] : []),
          "import org.springframework.util.LinkedMultiValueMap;",
          "import org.springframework.util.MultiValueMap;",
        ],
        setup: [
          "        MultiValueMap<String, Object> body = new LinkedMultiValueMap<>();",
          ...entries,
          "",
        ],
        argument: "body",
      };
    }

    default:
      return { imports: [], setup: [], argument: null };
  }
}

/** Headers, minus the ones Spring must set itself for multipart. */
function springHeaders(request: NormalizedRequest): string[] {
  return request.headers
    .filter((h) => !(request.body.kind === "form" && h.name.toLowerCase() === "content-type"))
    .map((h) => `            .header(${quoteDouble(h.name)}, ${quoteDouble(h.value)})`);
}

/** Spring 6 `RestClient` — the synchronous successor to RestTemplate. */
export const springRestClientGenerator: CodeGenerator = {
  id: "spring-restclient",
  label: "Spring RestClient",
  group: "Java",
  extension: ".java",
  language: "java",

  generate(request: NormalizedRequest): string {
    const method = request.method.toLowerCase();
    const known = ["get", "post", "put", "patch", "delete", "head", "options"];
    const usesShorthand = known.includes(method);

    const { imports, setup, argument } = springBody(request);

    return [
      "import org.springframework.web.client.RestClient;",
      ...(usesShorthand ? [] : ["import org.springframework.http.HttpMethod;"]),
      ...imports,
      "",
      "public class Main {",
      "    public static void main(String[] args) {",
      "        RestClient client = RestClient.create();",
      "",
      ...setup,
      "        String response = client",
      usesShorthand
        ? `            .${method}()`
        : `            .method(HttpMethod.valueOf(${quoteDouble(request.method)}))`,
      `            .uri(${quoteDouble(request.fullUrl)})`,
      ...springHeaders(request),
      ...(argument ? [`            .body(${argument})`] : []),
      "            .retrieve()",
      "            .body(String.class);",
      "",
      "        System.out.println(response);",
      "    }",
      "}",
    ].join("\n");
  },
};

/** Spring `WebClient` — the reactive client. */
export const springWebClientGenerator: CodeGenerator = {
  id: "spring-webclient",
  label: "Spring WebClient",
  group: "Java",
  extension: ".java",
  language: "java",

  generate(request: NormalizedRequest): string {
    const { imports, setup, argument } = springBody(request);

    // Multipart goes through BodyInserters so Spring encodes the parts.
    const bodyCall = argument
      ? request.body.kind === "form"
        ? [`            .body(BodyInserters.fromMultipartData(${argument}))`]
        : [`            .bodyValue(${argument})`]
      : [];

    return [
      "import org.springframework.http.HttpMethod;",
      ...(request.body.kind === "form"
        ? ["import org.springframework.web.reactive.function.BodyInserters;"]
        : []),
      "import org.springframework.web.reactive.function.client.WebClient;",
      ...imports,
      "",
      "public class Main {",
      "    public static void main(String[] args) {",
      "        WebClient client = WebClient.create();",
      "",
      ...setup,
      "        String response = client",
      `            .method(HttpMethod.valueOf(${quoteDouble(request.method)}))`,
      `            .uri(${quoteDouble(request.fullUrl)})`,
      ...springHeaders(request),
      ...bodyCall,
      "            .retrieve()",
      "            .bodyToMono(String.class)",
      "            .block();",
      "",
      "        System.out.println(response);",
      "    }",
      "}",
    ].join("\n");
  },
};
