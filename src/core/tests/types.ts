/**
 * Assertions and captures — the tests a request carries.
 *
 * Deliberately declarative rather than a scripting language. A rule is a small
 * record the UI can render as a form, the runner can evaluate without a
 * sandbox, and an export can carry safely. Nothing here executes user code:
 * every operator below is a comparison this file implements itself.
 *
 * Mirrored in Rust by `storage::models::StoredTests`.
 */

/** Where an assertion reads its value from. */
export type TestSource = "status" | "duration" | "body" | "header" | "json";

export type TestOperator =
  | "equals"
  | "notEquals"
  | "contains"
  | "notContains"
  | "matches"
  | "exists"
  | "notExists"
  | "lessThan"
  | "greaterThan";

export interface Assertion {
  id: string;
  enabled: boolean;
  source: TestSource;
  /** A JSON path for `json`, a header name for `header`; unused otherwise. */
  path: string;
  operator: TestOperator;
  expected: string;
}

/** Where a capture reads its value from. Duration is not worth capturing. */
export type CaptureSource = "status" | "body" | "header" | "json";

export interface Capture {
  id: string;
  enabled: boolean;
  source: CaptureSource;
  path: string;
  /** The variable to set, without braces. */
  variable: string;
  /**
   * Keeps the value out of the interface and out of every log. Suggested
   * automatically when the name looks like a credential.
   */
  secret: boolean;
}

/**
 * Where captured values are written.
 *
 * The empty string is the session-only scope: in memory, gone when Fogo closes,
 * never on disk. That stays the default because a captured value is usually a
 * token. An environment id instead persists each capture into that environment,
 * which is what a user asks for when they want `{{token}}` to survive a restart.
 */
export const SESSION_TARGET = "";

export interface RequestTests {
  assertions: Assertion[];
  captures: Capture[];
  /** An environment id, or [`SESSION_TARGET`]. Absent means session-only. */
  captureTarget?: string;
}

export function emptyTests(): RequestTests {
  return { assertions: [], captures: [], captureTarget: SESSION_TARGET };
}

export function hasTests(tests: RequestTests | undefined): boolean {
  if (!tests) return false;
  return tests.assertions.length > 0 || tests.captures.length > 0;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export interface AssertionResult {
  id: string;
  /** Human sentence, e.g. `status equals 200`. */
  label: string;
  passed: boolean;
  /** What the response actually held. Never shown for a secret capture. */
  actual: string;
  /** Why it failed. Empty when it passed. */
  message: string;
}

export interface CaptureResult {
  id: string;
  variable: string;
  found: boolean;
  /** Masked when the capture is marked secret. */
  preview: string;
  /** Why nothing was captured. Empty when it worked. */
  message: string;
}

export interface CapturedVariable {
  name: string;
  value: string;
  secret: boolean;
}

export interface TestOutcome {
  assertions: AssertionResult[];
  captures: CaptureResult[];
  /** What to write into the runtime scope. */
  variables: CapturedVariable[];
}

export function emptyOutcome(): TestOutcome {
  return { assertions: [], captures: [], variables: [] };
}

// ---------------------------------------------------------------------------
// Labels, shared by the editor and the results panel
// ---------------------------------------------------------------------------

export const SOURCE_LABELS: Record<TestSource, string> = {
  status: "Status code",
  duration: "Response time (ms)",
  body: "Body text",
  header: "Header",
  json: "JSON field",
};

export const OPERATOR_LABELS: Record<TestOperator, string> = {
  equals: "equals",
  notEquals: "does not equal",
  contains: "contains",
  notContains: "does not contain",
  matches: "matches regex",
  exists: "exists",
  notExists: "does not exist",
  lessThan: "is less than",
  greaterThan: "is greater than",
};

/** Operators that make sense for each source, in the order the editor lists them. */
export const OPERATORS_FOR: Record<TestSource, TestOperator[]> = {
  status: ["equals", "notEquals", "lessThan", "greaterThan"],
  duration: ["lessThan", "greaterThan", "equals"],
  body: ["contains", "notContains", "matches", "equals"],
  header: ["exists", "notExists", "equals", "notEquals", "contains", "matches"],
  json: [
    "equals",
    "notEquals",
    "exists",
    "notExists",
    "contains",
    "notContains",
    "matches",
    "lessThan",
    "greaterThan",
  ],
};

/** Sources that need a path, and what to call it. */
export const PATH_LABELS: Partial<Record<TestSource, string>> = {
  header: "Header name",
  json: "Field",
};

/** Operators that compare against nothing. */
export function needsExpected(operator: TestOperator): boolean {
  return operator !== "exists" && operator !== "notExists";
}

export function describeAssertion(assertion: Assertion): string {
  const subject =
    assertion.source === "header" || assertion.source === "json"
      ? `${SOURCE_LABELS[assertion.source]} ${assertion.path || "—"}`
      : SOURCE_LABELS[assertion.source];

  const operator = OPERATOR_LABELS[assertion.operator];
  return needsExpected(assertion.operator)
    ? `${subject} ${operator} ${assertion.expected}`
    : `${subject} ${operator}`;
}
