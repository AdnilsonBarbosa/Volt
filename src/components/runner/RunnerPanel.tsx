import { useRef, useState } from "react";
import { Check, X, Minus, Square, Loader, Play, Download, Table2, Trash2 } from "lucide-react";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { useRunnerStore } from "../../store/runnerStore";
import { formatDuration } from "../../core/utils";
import { downloadTextFile } from "../../core/files";
import { notify } from "../../core/notify";
import { DataError, describeDataSet, parseDataFile } from "../../core/runner/data";
import type { Assertion, RunOutcome } from "../../core/runner/types";

/**
 * The run results, as a panel over the main area.
 *
 * Shows the whole queue from the start, so progress is a real fraction rather
 * than a list that grows and gives no sense of how much is left.
 */
export function RunnerPanel() {
  const open = useRunnerStore((s) => s.open);
  const phase = useRunnerStore((s) => s.phase);
  const title = useRunnerStore((s) => s.title);
  const queue = useRunnerStore((s) => s.queue);
  const records = useRunnerStore((s) => s.records);
  const summary = useRunnerStore((s) => s.summary);
  const currentIndex = useRunnerStore((s) => s.currentIndex);
  const cancel = useRunnerStore((s) => s.cancel);
  const close = useRunnerStore((s) => s.close);
  const start = useRunnerStore((s) => s.start);
  const lastTarget = useRunnerStore((s) => s.lastTarget);
  const report = useRunnerStore((s) => s.report);

  /** Writes the finished run out as a file. */
  const save = (format: "json" | "html") => {
    const file = report(format);
    if (!file) return;
    const mime = format === "html" ? "text/html;charset=utf-8" : "application/json;charset=utf-8";
    if (downloadTextFile(file.name, file.contents, mime)) {
      notify(`Report saved as ${file.name}`, "success");
    }
  };

  if (!open) return null;

  const done = records.length;
  const total = queue.length;

  return (
    <section className="runner" aria-label="Run results">
      <header className="runner-head">
        <div className="runner-title">
          <span className="runner-name">{title}</span>
          <span className="runner-progress">
            {phase === "running" ? `${done} of ${total}` : `${total} request${total === 1 ? "" : "s"}`}
          </span>
        </div>

        <div className="runner-head-actions">
          {phase !== "running" && lastTarget && (
            <Button size="sm" variant="primary" onClick={() => void start(lastTarget)}>
              <Play size={11} fill="currentColor" />
              {records.length > 0 ? "Run again" : "Run"}
            </Button>
          )}

          {summary && (
            <>
              <Button size="sm" variant="ghost" onClick={() => save("html")}>
                <Download size={11} />
                HTML
              </Button>
              <Button size="sm" variant="ghost" onClick={() => save("json")}>
                <Download size={11} />
                JSON
              </Button>
            </>
          )}

          {phase === "running" ? (
            <Button size="sm" onClick={cancel}>
              <Square size={11} fill="currentColor" />
              Stop
            </Button>
          ) : (
            <Button size="sm" onClick={close}>
              Close
            </Button>
          )}
        </div>
      </header>

      {phase !== "running" && <RunOptionsBar />}

      {summary && (
        <div className="runner-summary">
          <Stat label="Passed" value={summary.passed} tone="passed" />
          <Stat label="Failed" value={summary.failed} tone="failed" />
          {summary.skipped > 0 && <Stat label="Skipped" value={summary.skipped} tone="skipped" />}
          <Stat label="Duration" value={formatDuration(summary.durationMs)} />
        </div>
      )}

      {phase === "running" && (
        <div className="runner-bar" role="progressbar" aria-valuenow={done} aria-valuemax={total}>
          <span style={{ width: `${total === 0 ? 0 : (done / total) * 100}%` }} />
        </div>
      )}

      <ol className="runner-list">
        {queue.map((item, index) => {
          const record = records[index];
          const running = phase === "running" && index === currentIndex;

          return (
            <li
              key={`${item.id}-${index}`}
              className={`runner-row ${record ? `runner-row-${record.outcome}` : ""}`}
            >
              <span className="runner-icon">
                {running ? (
                  <Loader size={12} className="runner-spin" />
                ) : record ? (
                  <OutcomeIcon outcome={record.outcome} />
                ) : (
                  <span className="runner-pending" />
                )}
              </span>

              <span className="runner-request">
                <span className="runner-request-name">
                  {item.name}
                  {/* Only when there is more than one pass: an iteration
                      number beside every row of a single run is noise. */}
                  {(item.iteration ?? 1) > 1 && (
                    <span className="runner-iteration">#{item.iteration}</span>
                  )}
                </span>
                <span className="runner-request-path">{item.path}</span>
              </span>

              {record && (
                <span className="runner-meta">
                  {record.assertions.length > 0 && (
                    <span
                      className="runner-assertions"
                      title={failedNames(record.assertions) || "Every assertion passed"}
                    >
                      {record.assertions.filter((a) => a.passed).length}/
                      {record.assertions.length}
                    </span>
                  )}
                  {record.error ? (
                    <span className="runner-error" title={record.error}>
                      {record.error}
                    </span>
                  ) : (
                    <>
                      <span className="runner-status">{record.status ?? "—"}</span>
                      <span className="runner-duration">{formatDuration(record.durationMs)}</span>
                    </>
                  )}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/**
 * How the next run is driven.
 *
 * Shown only when nothing is in flight: these change the shape of a run, and
 * changing them halfway through one would make the results mean two things.
 */
function RunOptionsBar() {
  const options = useRunnerStore((s) => s.options);
  const setOptions = useRunnerStore((s) => s.setOptions);
  const data = useRunnerStore((s) => s.data);
  const setData = useRunnerStore((s) => s.setData);

  const fileInput = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setError(null);
    try {
      setData(parseDataFile(await file.text(), file.name));
    } catch (e) {
      setData(null);
      setError(e instanceof DataError ? `${e.message} ${e.hint}`.trim() : "That file could not be read.");
    }
  };

  return (
    <div className="runner-options">
      <label className="runner-option">
        <span>Iterations</span>
        <input
          className="input runner-option-number"
          type="number"
          min={1}
          max={1000}
          value={options.iterations}
          aria-label="Iterations"
          // A data file decides the count, so the field would be a lie.
          disabled={data !== null}
          onChange={(e) => setOptions({ iterations: Math.max(1, Number(e.target.value) || 1) })}
        />
      </label>

      <label className="runner-option">
        <span>Delay</span>
        <input
          className="input runner-option-number"
          type="number"
          min={0}
          max={60000}
          step={100}
          value={options.delayMs}
          aria-label="Delay between requests in milliseconds"
          onChange={(e) => setOptions({ delayMs: Math.max(0, Number(e.target.value) || 0) })}
        />
        <span className="runner-option-unit">ms</span>
      </label>

      <label className="runner-option">
        <Checkbox
          ariaLabel="Stop at the first failure"
          checked={options.stopOnFailure}
          onChange={(stopOnFailure) => setOptions({ stopOnFailure })}
        />
        <span>Stop at first failure</span>
      </label>

      <div className="runner-option runner-option-data">
        {data ? (
          <>
            <Table2 size={12} />
            <span className="runner-data-name" title={describeDataSet(data)}>
              {data.name}
            </span>
            <span className="runner-option-unit">{describeDataSet(data)}</span>
            <button
              className="runner-data-clear"
              aria-label="Remove the data file"
              onClick={() => setData(null)}
            >
              <Trash2 size={11} />
            </button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" onClick={() => fileInput.current?.click()}>
              <Table2 size={11} />
              Data file…
            </Button>
            <span className="runner-option-unit">CSV or JSON — one iteration per row</span>
          </>
        )}
        <input
          ref={fileInput}
          type="file"
          accept=".csv,.json,.tsv,.txt"
          className="runner-file-input"
          onChange={(e) => void readFile(e.target.files?.[0])}
        />
      </div>

      {error && <p className="runner-data-error">{error}</p>}
    </div>
  );
}

/** The failures, for the row's tooltip — a bare `2/3` says nothing on its own. */
function failedNames(assertions: Assertion[]): string {
  return assertions
    .filter((assertion) => !assertion.passed)
    .map((assertion) => `${assertion.name}${assertion.message ? ` — ${assertion.message}` : ""}`)
    .join("\n");
}

function OutcomeIcon({ outcome }: { outcome: RunOutcome }) {
  if (outcome === "passed") return <Check size={12} />;
  if (outcome === "failed") return <X size={12} />;
  return <Minus size={12} />;
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number | string;
  tone?: RunOutcome;
}) {
  return (
    <div className={`runner-stat ${tone ? `runner-stat-${tone}` : ""}`}>
      <span className="runner-stat-value">{value}</span>
      <span className="runner-stat-label">{label}</span>
    </div>
  );
}
