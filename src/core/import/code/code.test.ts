/**
 * Code import, including round trips.
 *
 * The round-trip tests are the strongest check available here: generate code
 * from a request, read it back, and require the two to describe the same call.
 * A bug in either direction shows up as a mismatch.
 */
import { describe, expect, it } from "vitest";
import { nanoid } from "nanoid";
import {
  axiosLanguage,
  csharpLanguage,
  dartLanguage,
  detectCodeLanguage,
  fetchLanguage,
  javaLanguage,
  phpLanguage,
  pythonLanguage,
} from "./index";
import { codeImporter } from "./importer";
import { generateCode } from "../../codegen";
import { parseImport } from "../detect";
import type { HttpMethod, KeyValue, RequestSpec } from "../../types";
import { emptyAuth } from "../../types";

const row = (key: string, value: string): KeyValue => ({
  id: nanoid(6),
  key,
  value,
  enabled: true,
});

function request(overrides: Partial<RequestSpec> = {}): RequestSpec {
  return {
    id: "r1",
    name: "Create user",
    method: "GET" as HttpMethod,
    url: "https://api.example.com/users",
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    auth: emptyAuth(),
    timeoutMs: 30000,
    followRedirects: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

describe("detection", () => {
  const cases: [string, string][] = [
    ["curl https://a.dev/users", "curl"],
    ["const r = await fetch('https://a.dev');", "fetch"],
    ["const response = await axios({ url: 'https://a.dev' });", "axios"],
    ["import requests\nresponse = requests.get('https://a.dev')", "python-requests"],
    ["HttpRequest.newBuilder().uri(URI.create(\"https://a.dev\"))", "java-httpclient"],
    ['var request = new HttpRequestMessage(new HttpMethod("GET"), "https://a.dev");', "csharp-httpclient"],
    ["$curl = curl_init();\ncurl_setopt_array($curl, [CURLOPT_URL => 'https://a.dev']);", "php-curl"],
    ["import 'package:http/http.dart' as http;\nfinal url = Uri.parse('https://a.dev');", "dart-http"],
  ];

  it.each(cases)("recognises %s", (source, expected) => {
    const detection = detectCodeLanguage(source);
    expect(detection.language?.id).toBe(expected);
    expect(detection.uncertain).toBe(false);
  });

  it("returns nothing for prose", () => {
    const detection = detectCodeLanguage("this is just a sentence about an API");
    expect(detection.language).toBeNull();
  });

  it("prefers axios over fetch when both appear", () => {
    const source = "const axios = require('axios');\naxios.get('https://a.dev');";
    expect(detectCodeLanguage(source).language?.id).toBe("axios");
  });
});

// ---------------------------------------------------------------------------
// Per-language parsing
// ---------------------------------------------------------------------------

describe("fetch", () => {
  it("reads method, URL, headers and a JSON body", () => {
    const parsed = fetchLanguage.parse(`
      const response = await fetch('https://api.example.com/users', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Trace': 'abc',
        },
        body: JSON.stringify({ name: 'volt', age: 3 }),
      });
    `);

    expect(parsed.method).toBe("POST");
    expect(parsed.url).toBe("https://api.example.com/users");
    expect(parsed.headers.map((h) => h.key)).toContain("X-Trace");
    expect(parsed.body.type).toBe("json");
    expect(JSON.parse(parsed.body.raw)).toEqual({ name: "volt", age: 3 });
  });

  it("defaults to GET without options", () => {
    const parsed = fetchLanguage.parse("await fetch('https://a.dev/x');");
    expect(parsed.method).toBe("GET");
  });

  it("splits the query string into params", () => {
    const parsed = fetchLanguage.parse("await fetch('https://a.dev/s?q=volt&page=2');");
    expect(parsed.url).toBe("https://a.dev/s");
    expect(parsed.params.map((p) => [p.key, p.value])).toEqual([
      ["q", "volt"],
      ["page", "2"],
    ]);
  });

  it("turns an Authorization header into bearer auth", () => {
    const parsed = fetchLanguage.parse(`
      await fetch('https://a.dev', { headers: { Authorization: 'Bearer abc.def' } });
    `);
    expect(parsed.auth.type).toBe("bearer");
    expect(parsed.auth.token).toBe("abc.def");
  });

  it("warns when the body is built at runtime", () => {
    const parsed = fetchLanguage.parse(`
      await fetch('https://a.dev', { method: 'POST', body: buildPayload() });
    `);
    expect(parsed.method).toBe("POST");
    expect(parsed.warnings.length).toBeGreaterThan(0);
  });

  it("reads a urlencoded body", () => {
    const parsed = fetchLanguage.parse(`
      await fetch('https://a.dev', {
        method: 'POST',
        body: new URLSearchParams({ name: 'volt' }),
      });
    `);
    expect(parsed.body.type).toBe("urlencoded");
    expect(parsed.body.form[0]).toMatchObject({ key: "name", value: "volt" });
  });
});

describe("axios", () => {
  it("reads the configuration object form", () => {
    const parsed = axiosLanguage.parse(`
      const response = await axios({
        method: 'post',
        url: 'https://api.example.com/users',
        headers: { 'X-Trace': 'abc' },
        params: { page: '2' },
        data: { name: 'volt' },
      });
    `);

    expect(parsed.method).toBe("POST");
    expect(parsed.url).toBe("https://api.example.com/users");
    expect(parsed.headers[0]).toMatchObject({ key: "X-Trace", value: "abc" });
    expect(parsed.params[0]).toMatchObject({ key: "page", value: "2" });
    expect(JSON.parse(parsed.body.raw)).toEqual({ name: "volt" });
  });

  it("reads the shorthand form", () => {
    const parsed = axiosLanguage.parse(`axios.get('https://a.dev/users');`);
    expect(parsed.method).toBe("GET");
    expect(parsed.url).toBe("https://a.dev/users");
  });

  it("reads a body from the second positional argument", () => {
    const parsed = axiosLanguage.parse(`axios.post('https://a.dev/users', { name: 'volt' });`);
    expect(parsed.method).toBe("POST");
    expect(JSON.parse(parsed.body.raw)).toEqual({ name: "volt" });
  });
});

describe("python requests", () => {
  it("reads a GET with headers and params", () => {
    const parsed = pythonLanguage.parse(`
import requests

url = 'https://api.example.com/users'
params = {
    'page': '2',
}
headers = {
    'X-Trace': 'abc',
}

response = requests.get(url, params=params, headers=headers)
    `);

    expect(parsed.method).toBe("GET");
    expect(parsed.url).toBe("https://api.example.com/users");
    expect(parsed.params[0]).toMatchObject({ key: "page", value: "2" });
    expect(parsed.headers[0]).toMatchObject({ key: "X-Trace", value: "abc" });
  });

  it("reads a JSON payload", () => {
    const parsed = pythonLanguage.parse(`
import requests

url = 'https://a.dev/users'
payload = {
    'name': 'volt',
}

response = requests.post(url, json=payload)
    `);
    expect(parsed.method).toBe("POST");
    expect(parsed.body.type).toBe("json");
    expect(JSON.parse(parsed.body.raw)).toEqual({ name: "volt" });
  });

  it("reads a literal URL passed inline", () => {
    const parsed = pythonLanguage.parse(`requests.delete('https://a.dev/users/1')`);
    expect(parsed.method).toBe("DELETE");
    expect(parsed.url).toBe("https://a.dev/users/1");
  });
});

describe("java, c#, php and dart", () => {
  it("reads a Java HttpClient snippet", () => {
    const parsed = javaLanguage.parse(`
      HttpRequest request = HttpRequest.newBuilder()
          .uri(URI.create("https://api.example.com/users"))
          .header("X-Trace", "abc")
          .method("POST", HttpRequest.BodyPublishers.ofString(body))
          .build();
    `);
    expect(parsed.method).toBe("POST");
    expect(parsed.url).toBe("https://api.example.com/users");
    expect(parsed.headers[0]).toMatchObject({ key: "X-Trace", value: "abc" });
  });

  it("reads a C# HttpClient snippet", () => {
    const parsed = csharpLanguage.parse(`
      var request = new HttpRequestMessage(new HttpMethod("PUT"), "https://a.dev/users/1");
      request.Headers.TryAddWithoutValidation("X-Trace", "abc");
    `);
    expect(parsed.method).toBe("PUT");
    expect(parsed.url).toBe("https://a.dev/users/1");
    expect(parsed.headers[0]).toMatchObject({ key: "X-Trace", value: "abc" });
  });

  it("reads a PHP cURL snippet", () => {
    const parsed = phpLanguage.parse(`
      $curl = curl_init();
      curl_setopt_array($curl, [
          CURLOPT_URL => 'https://a.dev/users',
          CURLOPT_CUSTOMREQUEST => 'POST',
          CURLOPT_HTTPHEADER => [
              'Content-Type: application/json',
          ],
      ]);
    `);
    expect(parsed.method).toBe("POST");
    expect(parsed.url).toBe("https://a.dev/users");
    expect(parsed.headers.some((h) => h.key === "Content-Type")).toBe(true);
  });

  it("reads a Dart http snippet", () => {
    const parsed = dartLanguage.parse(`
      import 'package:http/http.dart' as http;

      Future<void> main() async {
        final url = Uri.parse('https://a.dev/users');
        final response = await http.post(url, headers: {'X-Trace': 'abc'});
      }
    `);
    expect(parsed.method).toBe("POST");
    expect(parsed.url).toBe("https://a.dev/users");
  });
});

// ---------------------------------------------------------------------------
// Round trips
// ---------------------------------------------------------------------------

/** Compares the parts a round trip is expected to preserve. */
function expectEquivalent(
  original: RequestSpec,
  parsed: { method: string; url: string; params: KeyValue[]; headers: KeyValue[]; body: { type: string; raw: string } },
  options: { skipHeaders?: boolean } = {},
) {
  expect(parsed.method).toBe(original.method);
  expect(parsed.url).toBe(original.url.split("?")[0]);

  const expectedParams = original.params.filter((p) => p.enabled && p.key !== "");
  expect(parsed.params.map((p) => [p.key, p.value]).sort()).toEqual(
    expectedParams.map((p) => [p.key, p.value]).sort(),
  );

  if (!options.skipHeaders) {
    for (const header of original.headers.filter((h) => h.enabled && h.key !== "")) {
      const found = parsed.headers.find((h) => h.key.toLowerCase() === header.key.toLowerCase());
      expect(found?.value, `header ${header.key}`).toBe(header.value);
    }
  }

  if (original.body.type === "json") {
    expect(parsed.body.type).toBe("json");
    expect(JSON.parse(parsed.body.raw)).toEqual(JSON.parse(original.body.raw));
  } else if (original.body.type === "none") {
    expect(parsed.body.type).toBe("none");
  }
}

describe("round trip", () => {
  const scenarios: [string, RequestSpec][] = [
    ["a simple GET", request()],
    [
      "a GET with params",
      request({ url: "https://a.dev/search", params: [row("q", "volt"), row("page", "2")] }),
    ],
    [
      "a POST with JSON",
      request({
        method: "POST",
        headers: [row("Content-Type", "application/json")],
        body: { type: "json", raw: '{"name":"volt","age":3}', form: [] },
      }),
    ],
    [
      "a request with custom headers",
      request({ headers: [row("X-Trace", "abc-123"), row("Accept", "application/json")] }),
    ],
  ];

  describe.each(scenarios)("%s", (_name, spec) => {
    it("survives cURL", () => {
      const generated = generateCode(spec, "curl", { mode: "keep" });
      const result = parseImport(generated.code);
      const imported = result.collections[0].requests[0];
      expectEquivalent(spec, imported);
    });

    it("survives Fetch", () => {
      const generated = generateCode(spec, "fetch", { mode: "keep" });
      const parsed = fetchLanguage.parse(generated.code);
      expectEquivalent(spec, parsed);
    });

    it("survives Axios", () => {
      const generated = generateCode(spec, "axios", { mode: "keep" });
      const parsed = axiosLanguage.parse(generated.code);
      expectEquivalent(spec, parsed);
    });

    it("survives Python", () => {
      const generated = generateCode(spec, "python-requests", { mode: "keep" });
      const parsed = pythonLanguage.parse(generated.code);
      // `requests` sets the JSON content type itself, so it is not in the code.
      expectEquivalent(spec, parsed, { skipHeaders: spec.body.type === "json" });
    });
  });

  it("carries a bearer token through cURL", () => {
    const spec = request({
      auth: { ...emptyAuth(), type: "bearer", token: "{{token}}" },
    });
    const generated = generateCode(spec, "curl", { mode: "keep" });
    const imported = parseImport(generated.code).collections[0].requests[0];

    expect(imported.auth.type).toBe("bearer");
    expect(imported.auth.token).toBe("{{token}}");
  });

  it("carries a bearer token through Fetch", () => {
    const spec = request({ auth: { ...emptyAuth(), type: "bearer", token: "{{token}}" } });
    const parsed = fetchLanguage.parse(generateCode(spec, "fetch", { mode: "keep" }).code);

    expect(parsed.auth.type).toBe("bearer");
    expect(parsed.auth.token).toBe("{{token}}");
  });

  it("carries basic auth through cURL", () => {
    const spec = request({
      auth: { ...emptyAuth(), type: "basic", username: "volt", password: "{{password}}" },
    });
    const imported = parseImport(generateCode(spec, "curl", { mode: "keep" }).code)
      .collections[0].requests[0];

    // The password went through base64, so it comes back decoded.
    expect(imported.auth.type).toBe("basic");
    expect(imported.auth.username).toBe("volt");
  });

  it("preserves unicode through a round trip", () => {
    const spec = request({
      method: "POST",
      body: { type: "json", raw: '{"city":"São Vicente"}', form: [] },
    });
    const parsed = fetchLanguage.parse(generateCode(spec, "fetch", { mode: "keep" }).code);
    expect(JSON.parse(parsed.body.raw)).toEqual({ city: "São Vicente" });
  });

  it("preserves a quoted value through cURL", () => {
    const spec = request({ headers: [row("X-Note", `it's "quoted"`)] });
    const imported = parseImport(generateCode(spec, "curl", { mode: "keep" }).code)
      .collections[0].requests[0];
    expect(imported.headers.find((h) => h.key === "X-Note")?.value).toBe(`it's "quoted"`);
  });
});

// ---------------------------------------------------------------------------
// The importer wired into Smart Import
// ---------------------------------------------------------------------------

describe("code importer", () => {
  it("produces a single-request collection", () => {
    const result = codeImporter.parse({
      text: "await fetch('https://api.example.com/users', { method: 'POST' });",
    });
    expect(result.format).toBe("code");
    expect(result.collections[0].requests).toHaveLength(1);
    expect(result.collections[0].requests[0].method).toBe("POST");
  });

  it("is reachable through Smart Import without naming the language", () => {
    const result = parseImport("axios.get('https://api.example.com/users')");
    expect(result.collections[0].requests[0].url).toBe("https://api.example.com/users");
  });

  it("does not claim a JSON document", () => {
    expect(codeImporter.detect({ text: "{}", json: {} })).toBe(0);
  });

  it("leaves cURL to its own importer", () => {
    expect(codeImporter.detect({ text: "curl https://a.dev" })).toBe(0);
    expect(parseImport("curl https://a.dev").format).toBe("curl");
  });

  it("explains itself when the snippet cannot be read", () => {
    expect(() => codeImporter.parse({ text: "fetch(buildUrl());" })).toThrow(
      /could not be read/i,
    );
  });

  it("names what it managed to parse", () => {
    const parsed = fetchLanguage.parse(`
      await fetch('https://a.dev/x?a=1', {
        method: 'POST',
        headers: { 'X-A': 'b' },
        body: JSON.stringify({ a: 1 }),
      });
    `);
    expect(parsed.parsed).toContain("Method");
    expect(parsed.parsed).toContain("URL");
    expect(parsed.parsed.some((p) => p.startsWith("Headers"))).toBe(true);
    expect(parsed.parsed.some((p) => p.startsWith("Body"))).toBe(true);
  });
});
