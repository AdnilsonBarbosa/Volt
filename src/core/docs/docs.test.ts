import { describe, expect, it } from "vitest";
import { markdownFormat } from "./markdown";
import { htmlFormat } from "./html";
import { describeAuth } from "./describe";
import { safeValue, WITHHELD } from "../redact";
import type { ExportRequest, ExportTree } from "../export";
import { emptyAuth, type KeyValue } from "../types";

const row = (key: string, value: string, enabled = true, description = ""): KeyValue => ({
  id: `${key}-id`,
  key,
  value,
  enabled,
  ...(description ? { description } : {}),
});

function request(patch: Partial<ExportRequest> = {}): ExportRequest {
  return {
    name: "List users",
    method: "GET",
    url: "https://api.example.com/users",
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    auth: emptyAuth(),
    ...patch,
  };
}

function tree(patch: Partial<ExportTree> = {}): ExportTree {
  return {
    name: "Billing API",
    description: "Invoices and payments",
    folders: [],
    requests: [request()],
    variables: [],
    ...patch,
  };
}

const both = [markdownFormat, htmlFormat];

// ---------------------------------------------------------------------------
// What a document may contain
// ---------------------------------------------------------------------------

describe("withholding credentials", () => {
  it("prints a template but withholds a literal under a sensitive key", () => {
    expect(safeValue("Authorization", "{{token}}")).toBe("{{token}}");
    expect(safeValue("Authorization", "Bearer abc123")).toBe(WITHHELD);
    expect(safeValue("X-API-Key", "k-live-9")).toBe(WITHHELD);
    expect(safeValue("page", "1")).toBe("1");
    expect(safeValue("password", "")).toBe("");
  });

  it("keeps a literal credential out of both documents", () => {
    const full = tree({
      requests: [
        request({
          headers: [row("Authorization", "Bearer super-secret")],
          params: [row("api_key", "k-live-9")],
        }),
      ],
    });

    for (const format of both) {
      const text = format.render(full);
      expect(text).not.toContain("super-secret");
      expect(text).not.toContain("k-live-9");
      expect(text).toContain("Authorization");
      // The example stays runnable: the reader is told what to substitute.
      expect(text).toContain("YOUR_AUTHORIZATION");
      expect(text).toContain("YOUR_API_KEY");
    }
  });

  it("keeps a secret variable's value out of both documents", () => {
    const full = tree({
      variables: [
        { name: "baseUrl", value: "https://api.example.com", enabled: true, secret: false },
        { name: "token", value: "super-secret", enabled: true, secret: true },
      ],
    });

    for (const format of both) {
      const text = format.render(full);
      expect(text).not.toContain("super-secret");
      // The name is documented, so a reader knows what to obtain.
      expect(text).toContain("token");
      expect(text).toContain("https://api.example.com");
    }
  });

  it("describes an auth scheme without its credential", () => {
    expect(describeAuth({ ...emptyAuth(), type: "basic", username: "ana", password: "hunter2" }))
      .toBe("Basic authentication, username `ana`");
    expect(describeAuth({ ...emptyAuth(), type: "bearer", token: "abc123" })).toBe(
      "Bearer token in the Authorization header",
    );
    expect(describeAuth({ ...emptyAuth(), type: "bearer", token: "{{token}}" })).toContain(
      "{{token}}",
    );
    expect(
      describeAuth({
        ...emptyAuth(),
        type: "apikey",
        apiKeyName: "X-API-Key",
        apiKeyValue: "k-live",
        apiKeyLocation: "query",
      }),
    ).toBe("API key in the query parameter `X-API-Key`");
    expect(describeAuth(emptyAuth())).toBe("");
  });

  it("does not print a bearer token even in the example command", () => {
    const full = tree({
      requests: [request({ auth: { ...emptyAuth(), type: "bearer", token: "super-secret" } })],
    });

    for (const format of both) {
      expect(format.render(full)).not.toContain("super-secret");
    }
  });
});

// ---------------------------------------------------------------------------
// Content
// ---------------------------------------------------------------------------

describe("document contents", () => {
  const full = tree({
    requests: [request({ name: "Health", url: "https://api.example.com/health" })],
    folders: [
      {
        name: "Invoices",
        requests: [
          request({
            name: "Create invoice",
            method: "POST",
            url: "{{baseUrl}}/invoices",
            headers: [row("Content-Type", "application/json")],
            params: [row("dryRun", "true", false, "Skip persistence")],
            body: { type: "json", raw: '{"amount": 10}', form: [] },
            tests: {
              assertions: [
                {
                  id: "a1",
                  enabled: true,
                  source: "status",
                  path: "",
                  operator: "equals",
                  expected: "201",
                },
                {
                  id: "a2",
                  enabled: false,
                  source: "duration",
                  path: "",
                  operator: "lessThan",
                  expected: "500",
                },
              ],
              captures: [],
            },
          }),
        ],
        folders: [],
      },
    ],
  });

  it("lists every request, with its method and URL", () => {
    for (const format of both) {
      const text = format.render(full);
      expect(text).toContain("Health");
      expect(text).toContain("Create invoice");
      expect(text).toContain("{{baseUrl}}/invoices");
      expect(text).toContain("POST");
    }
  });

  it("documents parameters, headers and the body", () => {
    for (const format of both) {
      const text = format.render(full);
      expect(text).toContain("dryRun");
      expect(text).toContain("Skip persistence");
      expect(text).toContain("Content-Type");
      // HTML escapes the quotes, so this checks the body is present, not its
      // exact spelling; the escaping itself has its own test below.
      expect(text).toContain("amount");
    }
  });

  it("prints a JSON body verbatim in Markdown", () => {
    expect(markdownFormat.render(full)).toContain('{"amount": 10}');
  });

  it("turns assertions into what the endpoint is expected to return", () => {
    for (const format of both) {
      const text = format.render(full);
      expect(text).toContain("Status code equals 201");
      // A rule that is switched off is not documented as a promise.
      expect(text).not.toContain("less than 500");
    }
  });

  it("includes a runnable example per request", () => {
    for (const format of both) {
      const text = format.render(full);
      expect(text).toContain("curl");
    }
  });

  it("names the folder a request lives in", () => {
    for (const format of both) {
      expect(format.render(full)).toContain("Invoices");
    }
  });

  it("says so plainly when a collection is empty", () => {
    const empty = tree({ requests: [], folders: [] });
    for (const format of both) {
      expect(format.render(empty)).toContain("no requests yet");
    }
  });
});

// ---------------------------------------------------------------------------
// Markdown specifics
// ---------------------------------------------------------------------------

describe("markdown", () => {
  it("opens with the collection and links every endpoint", () => {
    const text = markdownFormat.render(tree());
    expect(text.startsWith("# Billing API")).toBe(true);
    expect(text).toContain("Invoices and payments");
    expect(text).toContain("[List users](#list-users)");
  });

  it("escapes a pipe so a table cell cannot break the table", () => {
    const text = markdownFormat.render(
      tree({ requests: [request({ params: [row("filter", "a|b")] })] }),
    );
    expect(text).toContain("a\\|b");
  });

  it("gives every request a unique anchor", () => {
    const text = markdownFormat.render(
      tree({
        requests: [request({ name: "Get" })],
        folders: [{ name: "Admin", requests: [request({ name: "Get" })], folders: [] }],
      }),
    );

    expect(text).toContain("(#get)");
    expect(text).toContain("(#admin-get)");
  });
});

// ---------------------------------------------------------------------------
// HTML specifics
// ---------------------------------------------------------------------------

describe("html", () => {
  it("is one self-contained page with no script and no external request", () => {
    const text = htmlFormat.render(tree());

    expect(text.startsWith("<!doctype html>")).toBe(true);
    expect(text).toContain("<style>");
    expect(text.toLowerCase()).not.toContain("<script");
    expect(text).not.toContain("src=");
    expect(text).not.toContain("http-equiv");
  });

  it("escapes content so a response body cannot become markup", () => {
    const text = htmlFormat.render(
      tree({
        requests: [
          request({
            name: "<img onerror=alert(1)>",
            body: { type: "text", raw: "<script>alert(1)</script>", form: [] },
          }),
        ],
      }),
    );

    expect(text).not.toContain("<img onerror");
    expect(text).not.toContain("<script>alert");
    expect(text).toContain("&lt;script&gt;");
  });

  it("titles the page after the collection", () => {
    expect(htmlFormat.render(tree())).toContain("<title>Billing API</title>");
  });

  it("anchors every endpoint to its section", () => {
    const text = htmlFormat.render(tree());
    expect(text).toContain('href="#list-users"');
    expect(text).toContain('id="list-users"');
  });
});
