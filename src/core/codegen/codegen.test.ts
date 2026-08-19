/**
 * Generator tests.
 *
 * Every generator is run against the same scenario matrix, so a language that
 * forgets headers or drops the body fails here rather than in someone's editor.
 */
import { describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import { GENERATORS, generateCode, generatorById } from "./index";
import { normalize, placeholderFor, slugify, type NormalizeOptions } from "./normalize";
import type { Environment } from "../storage";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue, RequestSpec } from "../types";
import { emptyAuth } from "../types";

const row = (key: string, value: string, enabled = true): KeyValue => ({
  id: nanoid(6),
  key,
  value,
  enabled,
});

function request(overrides: Partial<RequestSpec> = {}): RequestSpec {
  return {
    id: "r1",
    name: "Create user",
    method: "GET" as HttpMethod,
    url: "https://api.example.com/users",
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] } as BodySpec,
    auth: emptyAuth(),
    timeoutMs: 30000,
    followRedirects: true,
    ...overrides,
  };
}

const KEEP: NormalizeOptions = { mode: "keep" };

function code(spec: RequestSpec, id: string, options: NormalizeOptions = KEEP): string {
  return generateCode(spec, id, options).code;
}

const ALL_IDS = GENERATORS.map((g) => g.id);

// ---------------------------------------------------------------------------
// The shared matrix
// ---------------------------------------------------------------------------

describe.each(ALL_IDS)("%s", (id) => {
  const generator = generatorById(id)!;

  it("emits the URL for a simple GET", () => {
    const output = code(request(), id);
    expect(output).toContain("https://api.example.com/users");
    expect(output.length).toBeGreaterThan(20);
  });

  it("emits the method for a non-GET request", () => {
    const output = code(request({ method: "DELETE" }), id);
    expect(output.toUpperCase()).toContain("DELETE");
  });

  it("includes query parameters", () => {
    const output = code(
      request({ params: [row("page", "2"), row("q", "fogo")] }),
      id,
    );
    expect(output).toContain("page");
    expect(output).toContain("fogo");
  });

  it("omits disabled query parameters", () => {
    const output = code(request({ params: [row("draft", "1", false)] }), id);
    expect(output).not.toContain("draft");
  });

  it("includes headers", () => {
    const output = code(
      request({ headers: [row("X-Trace", "abc-123"), row("Accept", "application/json")] }),
      id,
    );
    expect(output).toContain("X-Trace");
    expect(output).toContain("abc-123");
    expect(output).toContain("Accept");
  });

  it("includes a JSON body", () => {
    const output = code(
      request({
        method: "POST",
        body: { type: "json", raw: '{"name":"fogo","age":3}', form: [] },
      }),
      id,
    );
    expect(output).toContain("name");
    expect(output).toContain("fogo");
  });

  it("sends the body as JSON", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{"a":1}', form: [] } }),
      id,
    );
    // Either the header is written out, or the library is told it is JSON and
    // sets the header itself — `requests` and axios both do the latter.
    const declaresJson =
      output.toLowerCase().includes("application/json") ||
      output.includes("json=") ||
      output.includes("JSON.stringify");
    expect(declaresJson).toBe(true);
  });

  it("includes a urlencoded body", () => {
    const output = code(
      request({
        method: "POST",
        body: { type: "urlencoded", raw: "", form: [row("name", "fogo")] },
      }),
      id,
    );
    expect(output).toContain("name");
    expect(output).toContain("fogo");
  });

  it("includes multipart fields", () => {
    const output = code(
      request({
        method: "POST",
        body: { type: "form", raw: "", form: [row("field", "value")] },
      }),
      id,
    );
    expect(output).toContain("field");
    expect(output).toContain("value");
  });

  it("emits a bearer header", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    const output = code(request({ auth }), id);
    expect(output).toContain("Authorization");
    expect(output).toContain("Bearer");
  });

  it("emits basic auth as an encoded header", () => {
    const auth: AuthConfig = {
      ...emptyAuth(),
      type: "basic",
      username: "fogo",
      password: "{{password}}",
    };
    const output = code(request({ auth }), id);
    expect(output).toContain("Authorization");
    expect(output).toContain("Basic ");
  });

  it("emits an api key header", () => {
    const auth: AuthConfig = {
      ...emptyAuth(),
      type: "apikey",
      apiKeyName: "X-API-Key",
      apiKeyValue: "{{apiKey}}",
      apiKeyLocation: "header",
    };
    const output = code(request({ auth }), id);
    expect(output).toContain("X-API-Key");
  });

  it("emits an api key query parameter", () => {
    const auth: AuthConfig = {
      ...emptyAuth(),
      type: "apikey",
      apiKeyName: "api_key",
      apiKeyValue: "k-123",
      apiKeyLocation: "query",
    };
    const output = code(request({ auth }), id, { mode: "keep" });
    expect(output).toContain("api_key");
  });

  it("keeps variables when asked to", () => {
    const output = code(request({ url: "{{baseUrl}}/users" }), id);
    expect(output).toContain("{{baseUrl}}");
  });

  it("preserves unicode", () => {
    const output = code(
      request({
        method: "POST",
        body: { type: "json", raw: '{"city":"São Vicente"}', form: [] },
      }),
      id,
    );
    expect(output).toContain("São Vicente");
  });

  it("survives a multiline JSON body", () => {
    const raw = '{\n  "name": "fogo",\n  "city": "Praia"\n}';
    const output = code(request({ method: "POST", body: { type: "json", raw, form: [] } }), id);
    expect(output).toContain("fogo");
    expect(output).toContain("Praia");
  });

  it("carries a value containing double quotes", () => {
    const output = code(request({ headers: [row("X-Note", 'He said "hi"')] }), id);
    expect(output).toContain("X-Note");
    // Either passed through — legal inside a single-quoted literal — or escaped.
    const verbatim = output.includes('He said "hi"');
    const escaped = output.includes('He said \\"hi\\"');
    expect(verbatim || escaped).toBe(true);
  });

  it("carries a value containing single quotes", () => {
    const output = code(request({ headers: [row("X-Note", "it's fine")] }), id);
    expect(output).toContain("X-Note");
    // Whatever the quoting style, the apostrophe must not end the literal
    // early and leave `s fine` as loose code.
    expect(output).not.toMatch(/'it's fine'/);
  });

  it("carries a Windows path without losing the backslashes", () => {
    const output = code(request({ headers: [row("X-Path", "C:\\temp\\file")] }), id);
    expect(output).toContain("X-Path");
    // Shell and nowdoc literals keep backslashes as-is; the rest double them.
    const verbatim = output.includes("C:\\temp\\file");
    const escaped = output.includes("C:\\\\temp\\\\file");
    expect(verbatim || escaped).toBe(true);
  });

  it("reports a file extension and language", () => {
    expect(generator.extension.startsWith(".")).toBe(true);
    expect(generator.language.length).toBeGreaterThan(0);
  });

  it("suggests a file name from the request name", () => {
    const result = generateCode(request({ name: "Create user" }), id, KEEP);
    expect(result.fileName).toBe(`create-user${generator.extension}`);
  });
});

// ---------------------------------------------------------------------------
// Secrets
// ---------------------------------------------------------------------------

describe("secrets", () => {
  const environment: Environment = {
    id: "env-1",
    workspaceId: "ws-1",
    name: "Local",
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    variables: [
      { id: "v1", name: "baseUrl", value: "https://api.example.com", secret: false, enabled: true, sortOrder: 0 },
      { id: "v2", name: "token", value: "", secret: true, enabled: true, sortOrder: 1 },
    ],
  };

  const resolve: NormalizeOptions = { mode: "resolve", environment };

  it("resolves a non-secret variable", () => {
    const output = code(request({ url: "{{baseUrl}}/users" }), "curl", resolve);
    expect(output).toContain("https://api.example.com/users");
    expect(output).not.toContain("{{baseUrl}}");
  });

  it("replaces a secret variable with a named placeholder", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    const output = code(request({ auth }), "curl", resolve);
    expect(output).toContain("YOUR_TOKEN");
  });

  it("flags that a placeholder was used", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    const result = generateCode(request({ auth }), "curl", resolve);
    expect(result.request.containsSecretPlaceholder).toBe(true);
    expect(result.request.placeholders).toContain("YOUR_TOKEN");
  });

  it("masks a literal credential typed into the auth tab", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "real-secret-token" };
    const output = code(request({ auth }), "curl", { mode: "keep" });
    expect(output).not.toContain("real-secret-token");
    expect(output).toContain("YOUR_TOKEN");
  });

  it("masks a literal password", () => {
    const auth: AuthConfig = {
      ...emptyAuth(),
      type: "basic",
      username: "fogo",
      password: "hunter2",
    };
    const result = generateCode(request({ auth }), "curl", { mode: "keep" });
    expect(result.code).not.toContain("hunter2");
    expect(result.request.containsSecretPlaceholder).toBe(true);
  });

  it("masks a literal api key", () => {
    const auth: AuthConfig = {
      ...emptyAuth(),
      type: "apikey",
      apiKeyName: "X-API-Key",
      apiKeyValue: "k-live-123",
      apiKeyLocation: "header",
    };
    const output = code(request({ auth }), "curl", { mode: "keep" });
    expect(output).not.toContain("k-live-123");
    expect(output).toContain("YOUR_API_KEY");
  });

  it("includes the real value only when explicitly asked", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "real-token" };
    const output = code(request({ auth }), "curl", { mode: "keep", revealSecrets: true });
    expect(output).toContain("real-token");
  });

  it("does not mask a variable reference, which is not itself a secret", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    const output = code(request({ auth }), "curl", { mode: "keep" });
    expect(output).toContain("{{token}}");
    expect(output).not.toContain("YOUR_TOKEN");
  });

  it("generates the collection's auth for a request that inherits", () => {
    // The collection's credential is in the OS vault, so what arrives here is
    // blank. Emitting nothing would produce code that silently fails to
    // authenticate; the placeholder says where the token goes.
    const auth: AuthConfig = { ...emptyAuth(), type: "inherit" };
    const inherited: AuthConfig = { ...emptyAuth(), type: "bearer" };
    const result = generateCode(request({ auth }), "curl", { mode: "keep", inherited });

    expect(result.code).toContain("Authorization");
    expect(result.code).toContain("YOUR_TOKEN");
    expect(result.request.containsSecretPlaceholder).toBe(true);
  });

  it("keeps a collection's variable reference as written", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "inherit" };
    const inherited: AuthConfig = { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    const output = code(request({ auth }), "curl", { mode: "keep", inherited });

    expect(output).toContain("{{token}}");
    expect(output).not.toContain("YOUR_TOKEN");
  });

  it("generates no authorization when there is nothing to inherit", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "inherit" };
    expect(code(request({ auth }), "curl", { mode: "keep" })).not.toContain("Authorization");
    expect(
      code(request({ auth }), "curl", { mode: "keep", inherited: emptyAuth() }),
    ).not.toContain("Authorization");
  });

  it("leaves an unknown variable visible rather than blanking it", () => {
    const output = code(request({ url: "{{missing}}/users" }), "curl", resolve);
    expect(output).toContain("{{missing}}");
  });

  it("skips a disabled variable", () => {
    const withDisabled: Environment = {
      ...environment,
      variables: [
        { id: "v1", name: "baseUrl", value: "https://x.dev", secret: false, enabled: false, sortOrder: 0 },
      ],
    };
    const output = code(request({ url: "{{baseUrl}}/users" }), "curl", {
      mode: "resolve",
      environment: withDisabled,
    });
    expect(output).toContain("{{baseUrl}}");
  });
});

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

describe("normalize", () => {
  it("splits the query string out of the URL", () => {
    const normalized = normalize(request({ url: "https://a.dev/s?ignored=1" }), KEEP);
    expect(normalized.url).toBe("https://a.dev/s");
  });

  it("rebuilds the full URL from the params table", () => {
    const normalized = normalize(
      request({ url: "https://a.dev/s", params: [row("q", "a b")] }),
      KEEP,
    );
    expect(normalized.fullUrl).toBe("https://a.dev/s?q=a%20b");
  });

  it("adds a content type implied by the body", () => {
    const normalized = normalize(
      request({ body: { type: "json", raw: "{}", form: [] } }),
      KEEP,
    );
    expect(normalized.contentType).toBe("application/json");
  });

  it("keeps an explicit content type", () => {
    const normalized = normalize(
      request({
        headers: [row("Content-Type", "application/vnd.api+json")],
        body: { type: "json", raw: "{}", form: [] },
      }),
      KEEP,
    );
    expect(normalized.contentType).toBe("application/vnd.api+json");
    expect(normalized.headers.filter((h) => h.name.toLowerCase() === "content-type")).toHaveLength(1);
  });

  it("does not add a second Authorization header", () => {
    const auth: AuthConfig = { ...emptyAuth(), type: "bearer", token: "{{token}}" };
    const normalized = normalize(
      request({ auth, headers: [row("Authorization", "Custom scheme")] }),
      KEEP,
    );
    expect(normalized.headers.filter((h) => h.name === "Authorization")).toHaveLength(1);
    expect(normalized.headers[0].value).toBe("Custom scheme");
  });

  it("drops headers the client sets itself", () => {
    const normalized = normalize(
      request({ headers: [row("Content-Length", "42"), row("Host", "a.dev")] }),
      KEEP,
    );
    expect(normalized.headers).toHaveLength(0);
  });

  it("parses a JSON body so generators can emit a literal", () => {
    const normalized = normalize(
      request({ body: { type: "json", raw: '{"a":1}', form: [] } }),
      KEEP,
    );
    expect(normalized.body.json).toEqual({ a: 1 });
  });

  it("keeps a variable inside a JSON string, which is still valid JSON", () => {
    const normalized = normalize(
      request({ body: { type: "json", raw: '{"id":"{{userId}}"}', form: [] } }),
      KEEP,
    );
    expect(normalized.body.json).toEqual({ id: "{{userId}}" });
    expect(normalized.body.raw).toContain("{{userId}}");
  });

  it("leaves json undefined when the body is not parseable", () => {
    // A variable used where a value is expected breaks the syntax.
    const normalized = normalize(
      request({ body: { type: "json", raw: '{"count":{{total}}}', form: [] } }),
      KEEP,
    );
    expect(normalized.body.json).toBeUndefined();
    expect(normalized.body.raw).toContain("{{total}}");
  });
});

describe("naming", () => {
  it("slugifies a request name", () => {
    expect(slugify("Create user")).toBe("create-user");
    expect(slugify("GET /users/{id}")).toBe("get-users-id");
    expect(slugify("   ")).toBe("request");
  });

  it("builds a readable placeholder from a variable name", () => {
    expect(placeholderFor("token")).toBe("YOUR_TOKEN");
    expect(placeholderFor("apiKey")).toBe("YOUR_API_KEY");
    expect(placeholderFor("x-auth")).toBe("YOUR_X_AUTH");
  });
});

// ---------------------------------------------------------------------------
// Language-specific expectations
// ---------------------------------------------------------------------------

describe("cURL", () => {
  it("writes a runnable command", () => {
    const output = code(
      request({
        method: "POST",
        headers: [row("Content-Type", "application/json")],
        body: { type: "json", raw: '{"name":"fogo"}', form: [] },
      }),
      "curl",
    );
    expect(output).toMatch(/^curl -X POST /);
    expect(output).toContain("-H 'Content-Type: application/json'");
    expect(output).toContain(`-d '{"name":"fogo"}'`);
  });

  it("quotes a value containing a single quote", () => {
    const output = code(request({ headers: [row("X-Note", "it's fine")] }), "curl");
    expect(output).toContain(`'X-Note: it'\\''s fine'`);
  });
});

describe("Python", () => {
  it("uses json= for a parseable body", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{"a":1}', form: [] } }),
      "python-requests",
    );
    expect(output).toContain("json=payload");
    expect(output).toContain("requests.post(");
  });

  it("renders JSON literals in Python syntax", () => {
    const output = code(
      request({
        method: "POST",
        body: { type: "json", raw: '{"ok":true,"missing":null}', form: [] },
      }),
      "python-requests",
    );
    expect(output).toContain("True");
    expect(output).toContain("None");
    expect(output).not.toContain("true");
  });
});

describe("JavaScript", () => {
  it("emits JSON.stringify with an object literal", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{"a":1}', form: [] } }),
      "fetch",
    );
    expect(output).toContain("JSON.stringify(");
    expect(output).toContain('"a": 1');
  });

  it("lets the browser set the multipart content type", () => {
    const output = code(
      request({
        method: "POST",
        body: { type: "form", raw: "", form: [row("a", "b")] },
      }),
      "fetch",
    );
    expect(output).toContain("FormData");
    expect(output).not.toContain("multipart/form-data");
  });
});

describe("C#", () => {
  it("puts the content type on the content, not the request", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: "{}", form: [] } }),
      "csharp-httpclient",
    );
    expect(output).toContain("new StringContent(body, Encoding.UTF8, \"application/json\")");
    expect(output).not.toContain('request.Headers.TryAddWithoutValidation("Content-Type"');
  });
});

describe("Go", () => {
  it("imports only what it uses", () => {
    const withoutBody = code(request(), "go-http");
    expect(withoutBody).not.toContain('"strings"');

    const withBody = code(
      request({ method: "POST", body: { type: "json", raw: "{}", form: [] } }),
      "go-http",
    );
    expect(withBody).toContain('"strings"');
  });

  it("uses a raw literal for a multiline body", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{\n  "a": 1\n}', form: [] } }),
      "go-http",
    );
    expect(output).toContain("body := `");
  });
});

describe("Java", () => {
  it("uses a text block for a multiline body", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{\n  "a": 1\n}', form: [] } }),
      "java-httpclient",
    );
    expect(output).toContain('"""');
  });

  it("produces a compilable-looking class", () => {
    const output = code(request(), "java-httpclient");
    expect(output).toContain("public class Main");
    expect(output).toContain("import java.net.http.HttpClient;");
  });
});

describe("PHP", () => {
  it("uses a nowdoc for a multiline body so $ is not interpolated", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{\n  "cost": "$5"\n}', form: [] } }),
      "php-curl",
    );
    expect(output).toContain("<<<'JSON'");
  });
});

describe("Dart", () => {
  it("uses a raw string when the body contains a dollar sign", () => {
    const output = code(
      request({ method: "POST", body: { type: "json", raw: '{"cost":"$5"}', form: [] } }),
      "dart-http",
    );
    expect(output).toMatch(/r['']/);
  });
});

describe("registry", () => {
  it("exposes every advertised language", () => {
    expect(GENERATORS.length).toBeGreaterThanOrEqual(12);
    const labels = GENERATORS.map((g) => `${g.group} ${g.label}`);
    expect(labels).toContain("Shell cURL");
    expect(labels).toContain("Java HttpClient");
    expect(labels).toContain("Java Spring RestClient");
    expect(labels).toContain("Java Spring WebClient");
    expect(labels).toContain("JavaScript Fetch");
    expect(labels).toContain("JavaScript Axios");
    expect(labels).toContain("Python requests");
    expect(labels).toContain("C# HttpClient");
    expect(labels).toContain("PHP cURL");
    expect(labels).toContain("Go net/http");
    expect(labels).toContain("Dart http");
    expect(labels).toContain("Dart Dio");
  });

  it("has unique ids", () => {
    const ids = GENERATORS.map((g) => g.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("falls back to cURL for an unknown id", () => {
    expect(generatorById("nope")).toBeNull();
    expect(generateCode(request(), "nope", KEEP).code).toMatch(/^curl /);
  });
});
