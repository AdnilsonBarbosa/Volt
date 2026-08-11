import { Check, X } from "lucide-react";
import type { TestOutcome } from "../../core/tests/types";

/**
 * What the request's assertions and captures made of the response.
 *
 * A failure says what was expected and what arrived — a red mark with no
 * explanation just sends the user back to guess.
 */
export function TestResults({ outcome }: { outcome: TestOutcome }) {
  const { assertions, captures } = outcome;

  if (assertions.length === 0 && captures.length === 0) {
    return (
      <div className="tests-results-empty">
        This request has no assertions or captures. Add them in the Tests tab.
      </div>
    );
  }

  const failed = assertions.filter((a) => !a.passed).length;

  return (
    <div className="tests-results">
      {assertions.length > 0 && (
        <>
          <div className="tests-results-summary" role="status">
            {failed === 0
              ? `${assertions.length} passed`
              : `${assertions.length - failed} passed, ${failed} failed`}
          </div>

          <ul className="tests-results-list">
            {assertions.map((assertion) => (
              <li
                key={assertion.id}
                className={`tests-result ${assertion.passed ? "tests-result-pass" : "tests-result-fail"}`}
              >
                <span className="tests-result-icon" aria-hidden>
                  {assertion.passed ? <Check size={13} /> : <X size={13} />}
                </span>
                <span className="tests-result-label">{assertion.label}</span>
                {!assertion.passed && assertion.message && (
                  <span className="tests-result-message">{assertion.message}</span>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      {captures.length > 0 && (
        <>
          <div className="tests-results-summary">Captured</div>
          <ul className="tests-results-list">
            {captures.map((capture) => (
              <li
                key={capture.id}
                className={`tests-result ${capture.found ? "tests-result-pass" : "tests-result-fail"}`}
              >
                <span className="tests-result-icon" aria-hidden>
                  {capture.found ? <Check size={13} /> : <X size={13} />}
                </span>
                <span className="tests-result-label">{capture.variable || "—"}</span>
                <span className="tests-result-message">
                  {capture.found ? capture.preview : capture.message}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
