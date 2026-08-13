/**
 * Running a set of requests.
 *
 * Kept apart from the UI so the outcome of a run is a value that can be
 * asserted on, rendered, or later exported as a report.
 *
 * Pass and fail are decided by [`evaluate`]. Today that is the HTTP status;
 * when script assertions arrive they become the deciding factor and the status
 * becomes the fallback. That seam is the reason this is a function rather than
 * an inline comparison.
 */
import type { HttpResult, RequestSpec } from "../types";

export type RunOutcome = "passed" | "failed" | "skipped";

/** How a run is driven. */
export interface RunOptions {
  /** Passes over the list. Ignored when a data file supplies the count. */
  iterations: number;
  /** Milliseconds to wait between requests, to stay under a rate limit. */
  delayMs: number;
  /** Stop the whole run at the first failure rather than carrying on. */
  stopOnFailure: boolean;
}

export const DEFAULT_RUN_OPTIONS: RunOptions = {
  iterations: 1,
  delayMs: 0,
  stopOnFailure: false,
};

/** One assertion, once scripts exist. Empty until then. */
export interface Assertion {
  name: string;
  passed: boolean;
  message?: string;
}

export interface RunItem {
  /** The stored request's id. */
  id: string;
  name: string;
  /** Where it sits, e.g. `Test API / Users`. */
  path: string;
  request: RequestSpec;
  /**
   * Which pass over the list this is, from 1.
   *
   * A run driven by a data file covers the same requests once per row, so the
   * request id alone no longer identifies a result.
   */
  iteration?: number;
}

export interface RunRecord {
  item: RunItem;
  outcome: RunOutcome;
  status: number | null;
  durationMs: number;
  /** Set when the request never reached the server, or was refused. */
  error: string | null;
  assertions: Assertion[];
}

export interface RunSummary {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  /** Wall-clock time for the whole run. */
  durationMs: number;
}

/**
 * Decides whether one execution counts as a pass.
 *
 * A response is only half the question — a 500 that the author expected is a
 * pass once an assertion says so, and a 200 with the wrong body is a failure.
 * Assertions therefore win when there are any.
 */
export function evaluate(result: HttpResult, assertions: Assertion[]): RunOutcome {
  if (assertions.length > 0) {
    return assertions.every((assertion) => assertion.passed) ? "passed" : "failed";
  }

  // No assertions: the status is all we know.
  if (result.error) return "failed";
  if (result.status === null) return "failed";
  return result.status < 400 ? "passed" : "failed";
}

export function summarise(records: RunRecord[], durationMs: number): RunSummary {
  return {
    total: records.length,
    passed: records.filter((r) => r.outcome === "passed").length,
    failed: records.filter((r) => r.outcome === "failed").length,
    skipped: records.filter((r) => r.outcome === "skipped").length,
    durationMs,
  };
}
