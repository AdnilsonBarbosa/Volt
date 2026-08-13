import { nanoid } from "nanoid";
import { Plus, Trash2 } from "lucide-react";
import { Select } from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
import { IconButton } from "../ui/IconButton";
import {
  needsExpected,
  OPERATOR_LABELS,
  OPERATORS_FOR,
  PATH_LABELS,
  SOURCE_LABELS,
  type Assertion,
  type RequestTests,
  type TestOperator,
  type TestSource,
} from "../../core/tests/types";

/**
 * Editing a request's assertions.
 *
 * A form rather than a script editor. Every rule is a row the user fills in,
 * which keeps the feature safe (nothing is executed), fast (no engine to
 * start), and legible to somebody reading the collection months later.
 *
 * Capture rules used to live here too. They moved to their own Extract tab —
 * one editor per data structure, rather than the same rows in two places.
 */

const SOURCES: TestSource[] = ["status", "duration", "body", "header", "json"];

const PATH_PLACEHOLDER: Partial<Record<TestSource, string>> = {
  header: "Content-Type",
  json: "data.token",
};

function newAssertion(): Assertion {
  return {
    id: nanoid(8),
    enabled: true,
    source: "status",
    path: "",
    operator: "equals",
    expected: "200",
  };
}

export function TestsTab({
  tests,
  onChange,
}: {
  tests: RequestTests;
  onChange: (tests: RequestTests) => void;
}) {
  const setAssertions = (assertions: Assertion[]) => onChange({ ...tests, assertions });

  const patchAssertion = (id: string, patch: Partial<Assertion>) =>
    setAssertions(tests.assertions.map((a) => (a.id === id ? { ...a, ...patch } : a)));

  return (
    <div className="tests-tab">
      <section className="tests-section">
        <header className="tests-head">
          <div>
            <h3 className="tests-title">Assertions</h3>
            <p className="tests-note">
              Checked after every send. A request with assertions passes only when they all do.
            </p>
          </div>
          <button
            className="tests-add"
            onClick={() => setAssertions([...tests.assertions, newAssertion()])}
          >
            <Plus size={13} />
            Add assertion
          </button>
        </header>

        {tests.assertions.length === 0 ? (
          <p className="tests-empty">No assertions. The status code alone decides pass or fail.</p>
        ) : (
          <div className="tests-rows">
            {tests.assertions.map((assertion) => (
              <div className="tests-row" key={assertion.id}>
                <Checkbox
                  checked={assertion.enabled}
                  onChange={(enabled) => patchAssertion(assertion.id, { enabled })}
                />

                <Select
                  aria-label="Source"
                  value={assertion.source}
                  onChange={(e) => {
                    const source = e.target.value as TestSource;
                    const operators = OPERATORS_FOR[source];
                    patchAssertion(assertion.id, {
                      source,
                      // Keep the operator when the new source still allows it.
                      operator: operators.includes(assertion.operator)
                        ? assertion.operator
                        : operators[0],
                    });
                  }}
                >
                  {SOURCES.map((source) => (
                    <option key={source} value={source}>
                      {SOURCE_LABELS[source]}
                    </option>
                  ))}
                </Select>

                {PATH_LABELS[assertion.source] && (
                  <input
                    className="input tests-path"
                    aria-label={PATH_LABELS[assertion.source]}
                    placeholder={PATH_PLACEHOLDER[assertion.source]}
                    value={assertion.path}
                    onChange={(e) => patchAssertion(assertion.id, { path: e.target.value })}
                  />
                )}

                <Select
                  aria-label="Comparison"
                  value={assertion.operator}
                  onChange={(e) =>
                    patchAssertion(assertion.id, { operator: e.target.value as TestOperator })
                  }
                >
                  {OPERATORS_FOR[assertion.source].map((operator) => (
                    <option key={operator} value={operator}>
                      {OPERATOR_LABELS[operator]}
                    </option>
                  ))}
                </Select>

                {needsExpected(assertion.operator) && (
                  <input
                    className="input tests-expected"
                    aria-label="Expected value"
                    placeholder="Expected"
                    value={assertion.expected}
                    onChange={(e) => patchAssertion(assertion.id, { expected: e.target.value })}
                  />
                )}

                <IconButton
                  label="Remove assertion"
                  onClick={() =>
                    setAssertions(tests.assertions.filter((a) => a.id !== assertion.id))
                  }
                >
                  <Trash2 size={13} />
                </IconButton>
              </div>
            ))}
          </div>
        )}
      </section>

    </div>
  );
}
