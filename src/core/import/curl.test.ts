import { describe, expect, it } from "vitest";
import { curlImporter, parseCurl, tokenize } from "./curl";
import { ImportError } from "./types";

const parse = (command: string) => parseCurl(command).request;

describe("tokenize", () => {
  it("splits on whitespace", () => {
    expect(tokenize("curl -X GET https://a.dev")).toEqual([
      "curl",
      "-X",
      "GET",
      "https://a.dev",
    ]);
  });

  it("keeps quoted strings whole", () => {
    expect(tokenize(`curl -H "Content-Type: application/json"`)).toEqual([
      "curl",
      "-H",
      "Content-Type: application/json",
    ]);
  });

  it("treats single quotes as literal", () => {
    expect(tokenize(`curl -d '{"a":"b\\n"}'`)).toEqual(["curl", "-d", '{"a":"b\\n"}']);
  });

  it("unescapes only what a shell would inside double quotes", () => {
    // \" becomes ", but \n stays as a literal backslash-n for the JSON parser.
    expect(tokenize(`curl -d "{\\"a\\":\\"b\\"}"`)).toEqual(["curl", "-d", '{"a":"b"}']);
  });

  it("follows backslash line continuations", () => {
    const command = 'curl https://a.dev \\\n  -H "Accept: application/json"';
    expect(tokenize(command)).toEqual(["curl", "https://a.dev", "-H", "Accept: application/json"]);
  });

  it("preserves an empty quoted argument", () => {
    expect(tokenize(`curl -d ""`)).toEqual(["curl", "-d", ""]);
  });

  it("rejects an unclosed quote", () => {
    expect(() => tokenize(`curl -H "unterminated`)).toThrow(ImportError);
  });
});

describe("basic commands", () => {
  it("imports a bare GET", () => {
    const request = parse("curl https://api.example.com/users");
    expect(request.method).toBe("GET");
    expect(request.url).toBe("https://api.example.com/users");
    expect(request.headers).toHaveLength(0);
    expect(request.body.type).toBe("none");
  });

  it("reads an explicit method", () => {
    expect(parse("curl -X DELETE https://a.dev/users/1").method).toBe("DELETE");
    expect(parse("curl --request PATCH https://a.dev/users/1").method).toBe("PATCH");
  });

  it("infers POST when a body is present without -X", () => {
    const request = parse(`curl https://a.dev/users -d '{"name":"fogo"}'`);
    expect(request.method).toBe("POST");
  });

  it("reads the URL given via --url", () => {
    expect(parse("curl --url https://a.dev/users").url).toBe("https://a.dev/users");
  });

  it("accepts the URL before or after the flags", () => {
    const before = parse(`curl https://a.dev/users -H "Accept: text/plain"`);
    const after = parse(`curl -H "Accept: text/plain" https://a.dev/users`);
    expect(before.url).toBe(after.url);
    expect(before.headers[0].value).toBe("text/plain");
  });
});

describe("headers", () => {
  it("imports several headers", () => {
    const request = parse(
      `curl https://a.dev -H "Content-Type: application/json" -H "X-Trace: abc"`,
    );
    expect(request.headers.map((h) => [h.key, h.value])).toEqual([
      ["Content-Type", "application/json"],
      ["X-Trace", "abc"],
    ]);
  });

  it("keeps colons inside a header value", () => {
    const request = parse(`curl https://a.dev -H "X-Time: 10:30:00"`);
    expect(request.headers[0].value).toBe("10:30:00");
  });

  it("maps User-Agent, Cookie and Referer flags to headers", () => {
    const request = parse(`curl https://a.dev -A "fogo/1.0" -b "session=1" -e "https://ref.dev"`);
    const names = request.headers.map((h) => h.key);
    expect(names).toContain("User-Agent");
    expect(names).toContain("Cookie");
    expect(names).toContain("Referer");
  });

  it("warns about a malformed header instead of dropping it silently", () => {
    const { warnings } = parseCurl(`curl https://a.dev -H "no-colon-here"`);
    expect(warnings.some((w) => w.message.includes("Could not read header"))).toBe(true);
  });
});

describe("query parameters", () => {
  it("splits the query string into the params table", () => {
    const request = parse("curl 'https://a.dev/search?q=fogo&page=2'");
    expect(request.url).toBe("https://a.dev/search");
    expect(request.params.map((p) => [p.key, p.value])).toEqual([
      ["q", "fogo"],
      ["page", "2"],
    ]);
  });

  it("decodes percent-encoded values", () => {
    const request = parse("curl 'https://a.dev/s?filter=a%20b%26c'");
    expect(request.params[0].value).toBe("a b&c");
  });

  it("handles a parameter without a value", () => {
    const request = parse("curl 'https://a.dev/s?debug'");
    expect(request.params[0]).toMatchObject({ key: "debug", value: "" });
  });

  it("leaves a malformed escape alone rather than throwing", () => {
    const request = parse("curl 'https://a.dev/s?q=%zz'");
    expect(request.params[0].value).toBe("%zz");
  });
});

describe("bodies", () => {
  it("imports a JSON body", () => {
    const request = parse(
      `curl -X POST https://a.dev/users -H "Content-Type: application/json" -d '{"name":"fogo"}'`,
    );
    expect(request.body.type).toBe("json");
    expect(request.body.raw).toBe('{"name":"fogo"}');
  });

  it("detects JSON even without a content-type header", () => {
    const request = parse(`curl -X POST https://a.dev -d '{"a":1}'`);
    expect(request.body.type).toBe("json");
  });

  it("treats a JSON-shaped body containing variables as JSON", () => {
    const request = parse(`curl -X POST https://a.dev -d '{"id":"{{userId}}"}'`);
    expect(request.body.type).toBe("json");
    expect(request.body.raw).toContain("{{userId}}");
  });

  it("imports a urlencoded body into rows", () => {
    const request = parse(
      `curl -X POST https://a.dev -H "Content-Type: application/x-www-form-urlencoded" -d "name=fogo&city=Praia"`,
    );
    expect(request.body.type).toBe("urlencoded");
    expect(request.body.form.map((f) => [f.key, f.value])).toEqual([
      ["name", "fogo"],
      ["city", "Praia"],
    ]);
  });

  it("imports --data-urlencode pairs", () => {
    const request = parse(`curl https://a.dev --data-urlencode "q=a b"`);
    expect(request.body.type).toBe("urlencoded");
    expect(request.body.form[0]).toMatchObject({ key: "q", value: "a b" });
  });

  it("joins repeated -d flags the way curl does", () => {
    const request = parse(`curl https://a.dev -d "a=1" -d "b=2"`);
    expect(request.body.raw).toBe("a=1&b=2");
  });

  it("imports multipart form fields", () => {
    const request = parse(`curl -X POST https://a.dev -F "name=fogo" -F "city=Praia"`);
    expect(request.body.type).toBe("form");
    expect(request.body.form).toHaveLength(2);
  });

  it("imports an attached file as a file row", () => {
    const request = parse(`curl -X POST https://a.dev -F "file=@/tmp/a.png"`);

    expect(request.body.form).toHaveLength(1);
    expect(request.body.form[0]).toMatchObject({
      key: "file",
      // The path is kept as written; it belongs to the machine that will send.
      value: "/tmp/a.png",
      kind: "file",
    });
  });

  it("drops cURL's type and filename hints from the path", () => {
    const request = parse(`curl -X POST https://a.dev -F "f=@/tmp/a.png;type=image/png"`);
    expect(request.body.form[0].value).toBe("/tmp/a.png");
  });

  it("says so when a field reads its value from a file instead of attaching one", () => {
    // `<path` inlines the contents, which the editor has no way to hold.
    const { warnings } = parseCurl(`curl -X POST https://a.dev -F "notes=</tmp/a.txt"`);
    expect(warnings.some((w) => w.message.includes("/tmp/a.txt"))).toBe(true);
  });

  it("keeps a plain text body as text", () => {
    const request = parse(`curl -X POST https://a.dev -H "Content-Type: text/plain" -d "hello"`);
    expect(request.body.type).toBe("text");
    expect(request.body.raw).toBe("hello");
  });

  it("preserves a multiline JSON body", () => {
    const command = `curl -X POST https://a.dev -d '{\n  "name": "fogo",\n  "city": "Praia"\n}'`;
    const request = parse(command);
    expect(request.body.raw).toContain("\n");
    expect(JSON.parse(request.body.raw)).toEqual({ name: "fogo", city: "Praia" });
  });

  it("preserves unicode in a body", () => {
    const request = parse(`curl -X POST https://a.dev -d '{"city":"São Vicente"}'`);
    expect(request.body.raw).toContain("São Vicente");
  });
});

describe("authorization", () => {
  it("turns a Bearer header into bearer auth", () => {
    const request = parse(`curl https://a.dev -H "Authorization: Bearer abc.def"`);
    expect(request.auth.type).toBe("bearer");
    expect(request.auth.token).toBe("abc.def");
    expect(request.headers.some((h) => h.key.toLowerCase() === "authorization")).toBe(false);
  });

  it("keeps a variable reference in a Bearer header", () => {
    const request = parse(`curl https://a.dev -H "Authorization: Bearer {{token}}"`);
    expect(request.auth.token).toBe("{{token}}");
  });

  it("turns -u into basic auth", () => {
    const request = parse(`curl https://a.dev -u fogo:s3cret`);
    expect(request.auth).toMatchObject({ type: "basic", username: "fogo", password: "s3cret" });
  });

  it("decodes a Basic header", () => {
    // "fogo:s3cret"
    const request = parse(`curl https://a.dev -H "Authorization: Basic Zm9nbzpzM2NyZXQ="`);
    expect(request.auth).toMatchObject({ type: "basic", username: "fogo", password: "s3cret" });
  });

  it("leaves an unrecognised Authorization scheme as a header", () => {
    const request = parse(`curl https://a.dev -H "Authorization: Custom xyz"`);
    expect(request.auth.type).toBe("none");
    expect(request.headers[0].value).toBe("Custom xyz");
  });
});

describe("errors and noise", () => {
  it("rejects text that is not a cURL command", () => {
    expect(() => parse("wget https://a.dev")).toThrow(ImportError);
  });

  it("rejects a command with no URL", () => {
    expect(() => parse(`curl -X POST -H "Accept: */*"`)).toThrow(ImportError);
  });

  it("ignores common cosmetic flags", () => {
    const { request, warnings } = parseCurl(
      "curl -sSL --compressed --insecure https://a.dev/users",
    );
    expect(request.url).toBe("https://a.dev/users");
    expect(warnings).toHaveLength(0);
  });

  it("expands a bundled short flag that carries a value", () => {
    // curl accepts -XPOST as -X POST.
    expect(parse("curl -XPOST https://a.dev/users").method).toBe("POST");
  });

  it("handles a bundle mixing cosmetic flags with a value flag", () => {
    const request = parse(`curl -sX PUT https://a.dev/users/1`);
    expect(request.method).toBe("PUT");
    expect(request.url).toBe("https://a.dev/users/1");
  });

  it("warns rather than failing on an unknown flag", () => {
    const { warnings } = parseCurl("curl --made-up-flag https://a.dev");
    expect(warnings.some((w) => w.message.includes("--made-up-flag"))).toBe(true);
  });

  it("handles a command copied with line continuations", () => {
    const command = [
      "curl -X POST 'https://api.example.com/users' \\",
      `  -H 'Authorization: Bearer {{token}}' \\`,
      `  -H 'Content-Type: application/json' \\`,
      `  -d '{"name":"Test"}'`,
    ].join("\n");

    const request = parse(command);
    expect(request.method).toBe("POST");
    expect(request.url).toBe("https://api.example.com/users");
    expect(request.auth.token).toBe("{{token}}");
    expect(request.body.raw).toBe('{"name":"Test"}');
  });
});

describe("detection", () => {
  it("recognises a cURL command", () => {
    expect(curlImporter.detect({ text: "curl https://a.dev" })).toBeGreaterThan(0.9);
  });

  it("does not claim unrelated text", () => {
    expect(curlImporter.detect({ text: '{"info":{"name":"x"}}' })).toBe(0);
  });

  it("produces a single-request collection", () => {
    const result = curlImporter.parse({ text: "curl https://a.dev/users" });
    expect(result.format).toBe("curl");
    expect(result.collections).toHaveLength(1);
    expect(result.collections[0].requests).toHaveLength(1);
  });
});
