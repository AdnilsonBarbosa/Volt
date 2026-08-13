import { nanoid } from "nanoid";
import { Plus, Trash2 } from "lucide-react";
import { Select } from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
import { IconButton } from "../ui/IconButton";
import { useLibraryStore } from "../../store/libraryStore";
import { looksSensitive } from "../../core/import/types";
import {
  SESSION_TARGET,
  SOURCE_LABELS,
  type Capture,
  type CaptureSource,
  type RequestTests,
} from "../../core/tests/types";

/**
 * Rules that pull values out of a response into variables.
 *
 * The same `captures` the runner has always evaluated, given their own tab and
 * a place to say where the values should be written. A rule is a row, not a
 * script: nothing here is executed, which is why it is safe to run on every
 * send.
 */

const CAPTURE_SOURCES: CaptureSource[] = ["json", "header", "body", "status"];

function newCapture(): Capture {
  return { id: nanoid(8), enabled: true, source: "json", path: "", variable: "", secret: false };
}

export function ExtractTab({
  tests,
  onChange,
}: {
  tests: RequestTests;
  onChange: (tests: RequestTests) => void;
}) {
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);
  const target = tests.captureTarget ?? SESSION_TARGET;

  const setCaptures = (captures: Capture[]) => onChange({ ...tests, captures });
  const patch = (id: string, next: Partial<Capture>) =>
    setCaptures(tests.captures.map((c) => (c.id === id ? { ...c, ...next } : c)));

  // An environment that was deleted leaves a dangling id; say so rather than
  // silently writing somewhere else.
  const targetMissing = target !== SESSION_TARGET && !environments.some((e) => e.id === target);

  // Writing into one environment while requests resolve against another is the
  // quiet way for this to look broken: the capture works, the value is stored,
  // and `{{name}}` still comes back unresolved on the next send.
  const elsewhere =
    target !== SESSION_TARGET && !targetMissing && target !== activeEnvironmentId;
  const targetName = environments.find((e) => e.id === target)?.name;
  const activeName = environments.find((e) => e.id === activeEnvironmentId)?.name;

  return (
    <div className="tests-tab">
      <section className="tests-section">
        <header className="tests-head">
          <div>
            <h3 className="tests-title">Extract</h3>
            <p className="tests-note">
              Runs after every send. Each rule reads one value from the response and puts it in a
              variable the next requests can use as <code>{"{{name}}"}</code>. A path that is not in
              the response leaves the previous value alone.
            </p>
          </div>
          <button className="tests-add" onClick={() => setCaptures([...tests.captures, newCapture()])}>
            <Plus size={13} />
            Add
          </button>
        </header>

        <div className="tests-row extract-target">
          <label className="extract-target-label" htmlFor="extract-target">
            Save to
          </label>
          <Select
            id="extract-target"
            value={target}
            onChange={(e) => onChange({ ...tests, captureTarget: e.target.value })}
          >
            <option value={SESSION_TARGET}>This session only</option>
            {environments.map((environment) => (
              <option key={environment.id} value={environment.id}>
                {environment.name}
              </option>
            ))}
          </Select>
          <p className="tests-note extract-target-note">
            {target === SESSION_TARGET
              ? "Values stay in memory and are gone when Volt closes. Nothing is written to disk."
              : "Values are written into that environment. Secrets go to the system credential store, never into the database."}
          </p>
        </div>

        {targetMissing && (
          <p className="tests-empty">
            The environment these rules wrote to no longer exists. Choose another one.
          </p>
        )}

        {elsewhere && (
          <p className="tests-warn">
            Values go into <strong>{targetName}</strong>, but requests resolve against{" "}
            <strong>{activeName ?? "no environment"}</strong>. Until you switch at the top,{" "}
            <code>{"{{name}}"}</code> will not find what is captured here.
          </p>
        )}

        {tests.captures.length === 0 ? (
          <p className="tests-empty">
            No rules yet. Add one, or right-click a value in a JSON response and choose
            <em> Set as Variable</em>.
          </p>
        ) : (
          <div className="tests-rows">
            <div className="tests-row extract-head" aria-hidden>
              <span className="extract-col-enabled" />
              <span className="extract-col-path">Path</span>
              <span className="extract-col-variable">Variable</span>
              <span className="extract-col-secret">Secret</span>
              <span className="extract-col-remove" />
            </div>

            {tests.captures.map((capture) => (
              <div className="tests-row" key={capture.id}>
                <Checkbox
                  checked={capture.enabled}
                  onChange={(enabled) => patch(capture.id, { enabled })}
                />

                {/* Only shown for rules that do not read a JSON path, so the
                    common case stays the three columns it looks like. */}
                {capture.source !== "json" && (
                  <Select
                    aria-label="Source"
                    value={capture.source}
                    onChange={(e) => patch(capture.id, { source: e.target.value as CaptureSource })}
                  >
                    {CAPTURE_SOURCES.map((source) => (
                      <option key={source} value={source}>
                        {SOURCE_LABELS[source]}
                      </option>
                    ))}
                  </Select>
                )}

                {capture.source !== "status" && (
                  <input
                    className="input tests-path"
                    aria-label="Path"
                    placeholder={capture.source === "header" ? "Content-Type" : "$.access_token"}
                    value={capture.path}
                    onChange={(e) => patch(capture.id, { path: e.target.value })}
                  />
                )}

                <span className="tests-arrow" aria-hidden>
                  →
                </span>

                <input
                  className="input tests-variable"
                  aria-label="Variable"
                  placeholder="token"
                  value={capture.variable}
                  onChange={(e) => {
                    const variable = e.target.value;
                    // A name that reads like a credential is treated as one
                    // unless the user clears the box themselves.
                    patch(capture.id, {
                      variable,
                      secret: capture.secret || looksSensitive(variable),
                    });
                  }}
                />

                <Checkbox
                  checked={capture.secret}
                  label="Secret"
                  onChange={(secret) => patch(capture.id, { secret })}
                />

                <IconButton
                  label="Remove rule"
                  onClick={() => setCaptures(tests.captures.filter((c) => c.id !== capture.id))}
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
