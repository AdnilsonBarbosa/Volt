import { describe, expect, it } from "vitest";
import { MISSING, parsePath, readPath, stringify } from "./jsonPath";
import { CAPTURE_MASK, runTests, toRunnerAssertions } from "./run";
import { describeAssertion, type Assertion, type Capture, type RequestTests } from "./types";
import type { HttpResult } from "../types";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function response(patch: Partial<HttpResult> = {}): HttpResult {
  return {
    requestId: "r1",
    status: 200,
    statusText: "OK",
    httpVersion: "HTTP/1.1",
    headers: [{ key: "Content-Type", value: "application/json" }],
    body: "{}",
    bodyBytes: 2,
    truncated: false,
    durationMs: 42,
    contentType: "application/json",
    finalUrl: "https://api.example.com/users",
    error: null,
    ...patch,
  };
}

function assertion(patch: Partial<Assertion> = {}): Assertion {
  return {
    id: "a1",
    enabled: true,
    source: "status",
    path: "",
    operator: "equals",
    expected: "200",
    ...patch,
  };
}

function capture(patch: Partial<Capture> = {}): Capture {
  return {
    id: "c1",
    enabled: true,
    source: "json",
    path: "token",
    variable: "token",
    secret: false,
    ...patch,
  };
}

const tests = (patch: Partial<RequestTests> = {}): RequestTests => ({
  assertions: [],
  captures: [],
  ...patch,
});

/** Runs one assertion and returns its result. */
function check(result: HttpResult, patch: Partial<Assertion>) {
  return runTests(result, tests({ assertions: [assertion(patch)] })).assertions[0];
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

describe("json paths", () => {
  it("splits the forms people actually write", () => {
    expect(parsePath("data.token")).toEqual(["data", "token"]);
    expect(parsePath("$.data.token")).toEqual(["data", "token"]);
    expect(parsePath("$data")).toEqual(["data"]);
    expect(parsePath("items[0].id")).toEqual(["items", "0", "id"]);
    expect(parsePath("[2]")).toEqual(["2"]);
    expect(parsePath('data["odd.key"]')).toEqual(["data", "odd.key"]);
    expect(parsePath("")).toEqual([]);
    expect(parsePath("   ")).toEqual([]);
  });

  it("reads nested values", () => {
    const value = { data: { items: [{ id: 7, name: "Ana" }], token: "abc" } };

    expect(readPath(value, "data.token")).toBe("abc");
    expect(readPath(value, "data.items[0].id")).toBe(7);
    expect(readPath(value, "data.items[0].name")).toBe("Ana");
  });

  it("counts a negative index from the end", () => {
    expect(readPath({ items: [1, 2, 3] }, "items[-1]")).toBe(3);
  });

  it("reports anything it cannot reach as missing, and never throws", () => {
    const value = { data: { token: "abc" } };

    expect(readPath(value, "data.missing")).toBe(MISSING);
    expect(readPath(value, "data.token.deeper")).toBe(MISSING);
    expect(readPath(value, "items[0]")).toBe(MISSING);
    expect(readPath({ items: [1] }, "items[9]")).toBe(MISSING);
    expect(readPath(null, "a")).toBe(MISSING);
  });

  it("cannot be used to reach the prototype chain", () => {
    expect(readPath({}, "__proto__")).toBe(MISSING);
    expect(readPath({}, "constructor.name")).toBe(MISSING);
  });

  it("distinguishes a null value from a missing one", () => {
    expect(readPath({ a: null }, "a")).toBeNull();
    expect(readPath({ a: null }, "b")).toBe(MISSING);
  });

  it("renders values the way an assertion needs them", () => {
    expect(stringify("text")).toBe("text");
    expect(stringify(7)).toBe("7");
    expect(stringify(true)).toBe("true");
    expect(stringify(null)).toBe("null");
    expect(stringify({ a: 1 })).toBe('{"a":1}');
  });
});

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

describe("assertions", () => {
  it("checks the status code", () => {
    expect(check(response(), { source: "status", expected: "200" }).passed).toBe(true);
    expect(check(response({ status: 404 }), { source: "status", expected: "200" }).passed).toBe(
      false,
    );
    expect(
      check(response({ status: 201 }), { source: "status", operator: "lessThan", expected: "300" })
        .passed,
    ).toBe(true);
  });

  it("says what arrived when a check fails", () => {
    const result = check(response({ status: 500 }), { source: "status", expected: "200" });
    expect(result.passed).toBe(false);
    expect(result.actual).toBe("500");
    expect(result.message).toContain("500");
  });

  it("checks the response time", () => {
    const slow = response({ durationMs: 1200 });
    expect(
      check(slow, { source: "duration", operator: "lessThan", expected: "1000" }).passed,
    ).toBe(false);
    expect(
      check(slow, { source: "duration", operator: "greaterThan", expected: "1000" }).passed,
    ).toBe(true);
  });

  it("checks a header, whatever its casing", () => {
    const result = response({ headers: [{ key: "content-type", value: "application/json" }] });

    expect(
      check(result, {
        source: "header",
        path: "Content-Type",
        operator: "contains",
        expected: "json",
      }).passed,
    ).toBe(true);
    expect(check(result, { source: "header", path: "X-Missing", operator: "exists" }).passed).toBe(
      false,
    );
    expect(
      check(result, { source: "header", path: "X-Missing", operator: "notExists" }).passed,
    ).toBe(true);
  });

  it("joins repeated headers rather than picking one", () => {
    const result = response({
      headers: [
        { key: "Set-Cookie", value: "a=1" },
        { key: "Set-Cookie", value: "b=2" },
      ],
    });

    expect(
      check(result, { source: "header", path: "Set-Cookie", operator: "contains", expected: "b=2" })
        .passed,
    ).toBe(true);
  });

  it("checks the body as text", () => {
    const result = response({ body: '{"message":"created"}' });

    expect(
      check(result, { source: "body", operator: "contains", expected: "created" }).passed,
    ).toBe(true);
    expect(
      check(result, { source: "body", operator: "notContains", expected: "deleted" }).passed,
    ).toBe(true);
    expect(
      check(result, { source: "body", operator: "matches", expected: "^\\{.*\\}$" }).passed,
    ).toBe(true);
  });

  it("checks a JSON field", () => {
    const result = response({ body: JSON.stringify({ data: { id: 7, active: true } }) });

    expect(check(result, { source: "json", path: "data.id", expected: "7" }).passed).toBe(true);
    expect(check(result, { source: "json", path: "data.active", expected: "true" }).passed).toBe(
      true,
    );
    expect(check(result, { source: "json", path: "data.missing", operator: "exists" }).passed).toBe(
      false,
    );
    expect(
      check(result, { source: "json", path: "data.id", operator: "greaterThan", expected: "5" })
        .passed,
    ).toBe(true);
  });

  it("says the body is not JSON rather than just failing", () => {
    const result = check(response({ body: "<html></html>" }), {
      source: "json",
      path: "data.id",
      operator: "exists",
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain("not JSON");
  });

  it("reports a broken regular expression instead of throwing", () => {
    const result = check(response({ body: "text" }), {
      source: "body",
      operator: "matches",
      expected: "([",
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain("not a valid regular expression");
  });

  it("reports a non-numeric comparison instead of guessing", () => {
    const result = check(response({ body: JSON.stringify({ name: "Ana" }) }), {
      source: "json",
      path: "name",
      operator: "lessThan",
      expected: "5",
    });

    expect(result.passed).toBe(false);
    expect(result.message).toContain("not a number");
  });

  it("fails everything when the request never completed", () => {
    const failed = response({
      status: null,
      error: { kind: "connection_refused", message: "Connection refused." },
    });

    const result = check(failed, { source: "status", operator: "notExists" });
    expect(result.passed).toBe(false);
    expect(result.message).toContain("did not complete");
  });

  it("skips assertions that are switched off", () => {
    const outcome = runTests(
      response({ status: 500 }),
      tests({ assertions: [assertion({ enabled: false })] }),
    );
    expect(outcome.assertions).toHaveLength(0);
  });

  it("describes itself in words", () => {
    expect(describeAssertion(assertion())).toBe("Status code equals 200");
    expect(
      describeAssertion(assertion({ source: "json", path: "data.id", operator: "exists" })),
    ).toBe("JSON field data.id exists");
  });
});

// ---------------------------------------------------------------------------
// Captures
// ---------------------------------------------------------------------------

describe("captures", () => {
  it("pulls a value out of a JSON response", () => {
    const outcome = runTests(
      response({ body: JSON.stringify({ token: "abc-123" }) }),
      tests({ captures: [capture()] }),
    );

    expect(outcome.variables).toEqual([{ name: "token", value: "abc-123", secret: false }]);
    expect(outcome.captures[0]).toMatchObject({ found: true, preview: "abc-123" });
  });

  it("captures from a header, the body and the status too", () => {
    const result = response({
      body: "plain text",
      status: 201,
      headers: [{ key: "X-Request-Id", value: "req-9" }],
    });

    const outcome = runTests(
      result,
      tests({
        captures: [
          capture({ id: "c1", source: "header", path: "X-Request-Id", variable: "requestId" }),
          capture({ id: "c2", source: "body", path: "", variable: "raw" }),
          capture({ id: "c3", source: "status", path: "", variable: "code" }),
        ],
      }),
    );

    expect(outcome.variables).toEqual([
      { name: "requestId", value: "req-9", secret: false },
      { name: "raw", value: "plain text", secret: false },
      { name: "code", value: "201", secret: false },
    ]);
  });

  it("never shows a secret's captured value", () => {
    const outcome = runTests(
      response({ body: JSON.stringify({ token: "super-secret" }) }),
      tests({ captures: [capture({ secret: true })] }),
    );

    expect(outcome.captures[0].preview).toBe(CAPTURE_MASK);
    // The value is still carried, because the next request needs it.
    expect(outcome.variables[0].value).toBe("super-secret");
    expect(outcome.variables[0].secret).toBe(true);
  });

  it("says why nothing was captured", () => {
    const outcome = runTests(
      response({ body: JSON.stringify({ other: 1 }) }),
      tests({ captures: [capture()] }),
    );

    expect(outcome.variables).toEqual([]);
    expect(outcome.captures[0]).toMatchObject({ found: false });
    expect(outcome.captures[0].message).toContain("Nothing was found");
  });

  it("refuses a capture with no variable name", () => {
    const outcome = runTests(
      response({ body: JSON.stringify({ token: "abc" }) }),
      tests({ captures: [capture({ variable: "  " })] }),
    );

    expect(outcome.variables).toEqual([]);
    expect(outcome.captures[0].message).toContain("No variable name");
  });

  it("serialises a captured object rather than dropping it", () => {
    const outcome = runTests(
      response({ body: JSON.stringify({ user: { id: 1 } }) }),
      tests({ captures: [capture({ path: "user", variable: "user" })] }),
    );

    expect(outcome.variables[0].value).toBe('{"id":1}');
  });

  it("still captures when an assertion failed", () => {
    const outcome = runTests(
      response({ status: 500, body: JSON.stringify({ token: "abc" }) }),
      tests({ assertions: [assertion()], captures: [capture()] }),
    );

    expect(outcome.assertions[0].passed).toBe(false);
    expect(outcome.variables).toEqual([{ name: "token", value: "abc", secret: false }]);
  });
});

// ---------------------------------------------------------------------------
// Feeding the runner
// ---------------------------------------------------------------------------

describe("runner assertions", () => {
  it("converts results into what the runner records", () => {
    const outcome = runTests(
      response({ status: 500 }),
      tests({ assertions: [assertion(), assertion({ id: "a2", expected: "500" })] }),
    );

    expect(toRunnerAssertions(outcome)).toEqual([
      { name: "Status code equals 200", passed: false, message: "Got 500." },
      { name: "Status code equals 500", passed: true, message: undefined },
    ]);
  });

  it("produces nothing when a request has no tests", () => {
    expect(runTests(response(), undefined)).toEqual({
      assertions: [],
      captures: [],
      variables: [],
    });
  });
});
