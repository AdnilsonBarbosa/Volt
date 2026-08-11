import { Check, X, Minus, Square, Loader } from "lucide-react";
import { Button } from "../ui/Button";
import { useRunnerStore } from "../../store/runnerStore";
import { formatDuration } from "../../core/utils";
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
      </header>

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
                <span className="runner-request-name">{item.name}</span>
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
