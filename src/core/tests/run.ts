/**
 * Evaluating a request's assertions and captures against one response.
 *
 * Pure: a response and a set of rules in, results out. No storage, no network,
 * no user code — every operator is implemented here, which is what makes these
 * tests safe to run automatically on every send.
 */
import type { HttpResult } from "../types";
import { MISSING, readPath, stringify, type PathValue } from "./jsonPath";
import {
  describeAssertion,
  emptyOutcome,
  needsExpected,
  type Assertion,
  type AssertionResult,
  type Capture,
  type CaptureResult,
  type CapturedVariable,
  type RequestTests,
  type TestOperator,
  type TestOutcome,
} from "./types";

/** What a secret capture shows instead of its value. */
export const CAPTURE_MASK = "••••••••••";

/** Longer previews are truncated; a captured body can be enormous. */
const PREVIEW_LIMIT = 120;

/**
 * The response body parsed once per evaluation.
 *
 * `undefined` means it is not JSON, which several rules need to report
 * precisely rather than as a plain failure.
 */
function parseBody(result: HttpResult): unknown | undefined {
  if (result.body === "") return undefined;
  try {
    return JSON.parse(result.body);
  } catch {
    return undefined;
  }
}

/** Every value for a header name, joined — headers may legitimately repeat. */
function headerValue(result: HttpResult, name: string): PathValue {
  const wanted = name.trim().toLowerCase();
  if (wanted === "") return MISSING;

  const matches = result.headers
    .filter((header) => header.key.toLowerCase() === wanted)
    .map((header) => header.value);

  return matches.length === 0 ? MISSING : matches.join(", ");
}

/** Reads whatever a rule points at, or `MISSING`. */
function read(result: HttpResult, source: string, path: string): PathValue {
  switch (source) {
    case "status":
      return result.status === null ? MISSING : result.status;
    case "duration":
      return result.durationMs;
    case "body":
      return result.body;
    case "header":
      return headerValue(result, path);
    case "json": {
      const parsed = parseBody(result);
      if (parsed === undefined) return MISSING;
      return readPath(parsed, path);
    }
    default:
      return MISSING;
  }
}

function compareNumbers(
  actual: PathValue,
  expected: string,
  compare: (a: number, b: number) => boolean,
): { passed: boolean; message: string } {
  const left = Number(typeof actual === "string" ? actual.trim() : actual);
  const right = Number(expected.trim());

  if (!Number.isFinite(left)) {
    return { passed: false, message: `${stringify(actual)} is not a number.` };
  }
  if (!Number.isFinite(right)) {
    return { passed: false, message: `“${expected}” is not a number.` };
  }
  return { passed: compare(left, right), message: "" };
}

/**
 * Applies one operator.
 *
 * A regex that does not compile is a failure with a message, never an
 * exception — a typo in a test must not take the send down with it.
 */
function apply(
  operator: TestOperator,
  actual: PathValue,
  expected: string,
): { passed: boolean; message: string } {
  const missing = actual === MISSING;
  const text = missing ? "" : stringify(actual);

  switch (operator) {
    case "exists":
      return {
        passed: !missing,
        message: missing ? "Nothing was found there." : "",
      };
    case "notExists":
      return { passed: missing, message: missing ? "" : `Found ${text}.` };
    default:
      break;
  }

  if (missing) return { passed: false, message: "Nothing was found there." };

  switch (operator) {
    case "equals":
      // Compared as text, so `200`, `"200"` and a JSON number all agree.
      return { passed: text === expected, message: text === expected ? "" : `Got ${text}.` };
    case "notEquals":
      return { passed: text !== expected, message: text !== expected ? "" : `Got ${text}.` };
    case "contains":
      return {
        passed: text.includes(expected),
        message: text.includes(expected) ? "" : "Not found in the value.",
      };
    case "notContains":
      return {
        passed: !text.includes(expected),
        message: !text.includes(expected) ? "" : "Found in the value.",
      };
    case "matches": {
      let pattern: RegExp;
      try {
        pattern = new RegExp(expected);
      } catch {
        return { passed: false, message: `“${expected}” is not a valid regular expression.` };
      }
      const passed = pattern.test(text);
      return { passed, message: passed ? "" : "The value did not match." };
    }
    case "lessThan":
      return compareNumbers(actual, expected, (a, b) => a < b);
    case "greaterThan":
      return compareNumbers(actual, expected, (a, b) => a > b);
    default:
      return { passed: false, message: "Unknown comparison." };
  }
}

function evaluateAssertion(result: HttpResult, assertion: Assertion): AssertionResult {
  const label = describeAssertion(assertion);

  // A request that never reached the server has nothing to assert on, and
  // saying "expected 200, got nothing" is clearer than a bare failure.
  if (result.error) {
    return {
      id: assertion.id,
      label,
      passed: false,
      actual: "",
      message: "The request did not complete.",
    };
  }

  if (assertion.source === "json" && parseBody(result) === undefined) {
    return {
      id: assertion.id,
      label,
      passed: false,
      actual: "",
      message: "The response body is not JSON.",
    };
  }

  const actual = read(result, assertion.source, assertion.path);
  const expected = needsExpected(assertion.operator) ? assertion.expected : "";
  const { passed, message } = apply(assertion.operator, actual, expected);

  return {
    id: assertion.id,
    label,
    passed,
    actual: actual === MISSING ? "" : truncate(stringify(actual)),
    message,
  };
}

function truncate(text: string): string {
  return text.length > PREVIEW_LIMIT ? `${text.slice(0, PREVIEW_LIMIT)}…` : text;
}

function evaluateCapture(
  result: HttpResult,
  capture: Capture,
): { result: CaptureResult; variable: CapturedVariable | null } {
  const base = { id: capture.id, variable: capture.variable };

  if (capture.variable.trim() === "") {
    return {
      result: { ...base, found: false, preview: "", message: "No variable name." },
      variable: null,
    };
  }

  if (result.error) {
    return {
      result: { ...base, found: false, preview: "", message: "The request did not complete." },
      variable: null,
    };
  }

  if (capture.source === "json" && parseBody(result) === undefined) {
    return {
      result: {
        ...base,
        found: false,
        preview: "",
        message: "The response body is not JSON.",
      },
      variable: null,
    };
  }

  const value = read(result, capture.source, capture.path);
  if (value === MISSING) {
    return {
      result: { ...base, found: false, preview: "", message: "Nothing was found there." },
      variable: null,
    };
  }

  const text = stringify(value);
  return {
    result: {
      ...base,
      found: true,
      // A captured credential is never rendered, not even once.
      preview: capture.secret ? CAPTURE_MASK : truncate(text),
      message: "",
    },
    variable: { name: capture.variable.trim(), value: text, secret: capture.secret },
  };
}

/**
 * Runs every enabled rule.
 *
 * Captures run even when an assertion failed: a login that returns 500 with a
 * useful error id is still worth capturing, and the failure is reported
 * separately.
 */
export function runTests(result: HttpResult, tests: RequestTests | undefined): TestOutcome {
  if (!tests) return emptyOutcome();

  const assertions = tests.assertions
    .filter((assertion) => assertion.enabled)
    .map((assertion) => evaluateAssertion(result, assertion));

  const captures: CaptureResult[] = [];
  const variables: CapturedVariable[] = [];

  for (const capture of tests.captures) {
    if (!capture.enabled) continue;
    const evaluated = evaluateCapture(result, capture);
    captures.push(evaluated.result);
    if (evaluated.variable) variables.push(evaluated.variable);
  }

  return { assertions, captures, variables };
}

/** How the runner reads an outcome: every assertion has to pass. */
export function toRunnerAssertions(outcome: TestOutcome) {
  return outcome.assertions.map((assertion) => ({
    name: assertion.label,
    passed: assertion.passed,
    message: assertion.message || undefined,
  }));
}
