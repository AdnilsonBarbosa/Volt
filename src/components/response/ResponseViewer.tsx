import { useMemo, useState } from "react";
import { Copy, WrapText, Check, RotateCw } from "lucide-react";
import type { HttpResult } from "../../core/types";
import { formatBytes, formatDuration } from "../../core/utils";
import { Tabs } from "../ui/Tabs";
import { VirtualCodeView } from "../ui/VirtualCodeView";
import { ErrorState } from "../ui/ErrorState";
import { Button } from "../ui/Button";
import { TestResults } from "./TestResults";
import { BinaryResponse } from "./BinaryResponse";
import type { TestOutcome } from "../../core/tests/types";

/**
 * Above this size, re-parsing and re-serialising the body costs enough main
 * thread time to be noticeable, so pretty-printing becomes opt-in.
 */
const AUTO_PRETTY_LIMIT = 2 * 1024 * 1024;

/**
 * Wrapping makes line heights variable, which turns off virtualisation. Past
 * this size the whole body would have to be laid out at once, so the toggle is
 * disabled rather than allowed to stall the window.
 */
const WRAP_LIMIT = 2 * 1024 * 1024;

function statusClass(status: number | null): string {
  if (status == null) return "status-danger";
  if (status < 300) return "status-success";
  if (status < 400) return "status-warning";
  return "status-danger";
}

function errorTitle(kind: string): string {
  switch (kind) {
    case "timeout":
    case "connection_timeout":
      return "Request timed out";
    case "connection_refused":
      return "Connection refused";
    case "dns":
      return "Host not found";
    case "tls":
      return "TLS error";
    case "invalid_url":
    case "unsupported_scheme":
      return "Invalid URL";
    case "unresolved_variable":
      return "Request not sent";
    case "canceled":
      return "Request canceled";
    default:
      return "Request failed";
  }
}

interface ResponseViewerProps {
  result: HttpResult | null;
  running: boolean;
  /** What this request's tests made of the response above. */
  tests: TestOutcome;
  /** Sends the same request again, offered when one failed. */
  onRetry?: () => void;
  /** True while the response fills the main area. */
  expanded?: boolean;
  onToggleExpand?: () => void;
}

export function ResponseViewer({
  result,
  running,
  tests,
  onRetry,
  expanded = false,
  onToggleExpand,
}: ResponseViewerProps) {
  const [view, setView] = useState<"pretty" | "raw">("pretty");
  const [tab, setTab] = useState("body");
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const [forcePretty, setForcePretty] = useState(false);

  const isJsonBody = useMemo(() => {
    if (!result?.body) return false;
    if ((result.contentType ?? "").includes("json")) return true;
    // Content-Type can lie or be missing; a cheap first-character probe avoids
    // parsing megabytes just to find out this is HTML.
    const head = result.body.trimStart()[0];
    return head === "{" || head === "[";
  }, [result?.body, result?.contentType]);

  const tooLargeToAutoPretty = (result?.bodyBytes ?? 0) > AUTO_PRETTY_LIMIT;
  const canWrap = (result?.bodyBytes ?? 0) <= WRAP_LIMIT;
  const showPretty = isJsonBody && view === "pretty" && (!tooLargeToAutoPretty || forcePretty);

  const prettyBody = useMemo(() => {
    if (!showPretty || !result) return null;
    try {
      return JSON.stringify(JSON.parse(result.body), null, 2);
    } catch {
      return null;
    }
  }, [showPretty, result]);

  const copyBody = async () => {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(prettyBody ?? result.body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1400);
    } catch {
      setCopied(false);
    }
  };

  if (running && !result) {
    return (
      <div className="response-viewer response-loading">
        <span className="loading-bar" />
        <div className="loading-text">Sending…</div>
      </div>
    );
  }

  if (!result) {
    // Quiet on purpose. This is the state the pane spends most of its life in,
    // so it should read as waiting rather than as something missing.
    return (
      <div className="response-viewer response-idle" role="region" aria-label="Response">
        <p className="response-idle-title">No response yet</p>
        <p className="response-idle-hint">
          Run the request to inspect the response. <kbd>Ctrl</kbd>
          <kbd>Enter</kbd>
        </p>
      </div>
    );
  }

  if (result.error) {
    return (
      <div className="response-viewer" role="region" aria-label="Response">
        <div className="response-header" role="status">
          <span className="response-status status-danger">{errorTitle(result.error.kind)}</span>
          <span className="response-meta tabular">{formatDuration(result.durationMs)}</span>
        </div>
        <ErrorState
          title={errorTitle(result.error.kind)}
          message={result.error.message}
          hint={result.error.hint}
          action={
            onRetry && (
              <Button size="sm" onClick={onRetry}>
                <RotateCw size={13} />
                Retry
              </Button>
            )
          }
        />
      </div>
    );
  }

  const testCount = tests.assertions.length + tests.captures.length;
  const testsFailed = tests.assertions.some((assertion) => !assertion.passed);

  // The first tab is named after what actually came back: a PDF is previewed,
  // not read as a body, and calling it "Body" would promise text.
  const kind = result.bodyKind ?? "text";
  const firstTab =
    kind === "pdf" || kind === "image"
      ? { id: "body", label: "Preview", badge: formatBytes(result.bodyBytes) }
      : kind === "binary"
        ? { id: "body", label: "File", badge: formatBytes(result.bodyBytes) }
        : { id: "body", label: "Body", badge: formatBytes(result.bodyBytes) };

  const bodyTabs = [
    firstTab,
    { id: "headers", label: "Headers", badge: String(result.headers.length) },
    ...(testCount > 0
      ? [
          {
            id: "tests",
            label: "Tests",
            badge: String(testCount),
            // The one thing a user must not miss on this screen.
            danger: testsFailed,
          },
        ]
      : []),
  ];

  const displayed = prettyBody ?? result.body;

  return (
    <div className="response-viewer" role="region" aria-label="Response">
      {/* Live region: the outcome of a send is announced, not just painted. */}
      <div className="response-header" role="status">
        <span className={`response-status ${statusClass(result.status)}`}>
          {result.status} {result.statusText}
        </span>
        <span className="response-meta tabular">{formatDuration(result.durationMs)}</span>
        <span className="response-meta tabular">{formatBytes(result.bodyBytes)}</span>
        {result.httpVersion && (
          <span className="response-meta response-version">{result.httpVersion}</span>
        )}
        {result.truncated && <span className="response-truncated">Truncated at 50 MB</span>}
      </div>

      <Tabs items={bodyTabs} activeId={tab} onChange={setTab} />

      <div className="response-content">
        {tab === "tests" && <TestResults outcome={tests} />}

        {tab === "headers" && (
          <div className="response-headers-scroll">
            <table className="response-headers-table">
              <tbody>
                {result.headers.map((h, i) => (
                  <tr key={`${h.key}-${i}`}>
                    <td className="rh-key">{h.key}</td>
                    <td className="rh-value">{h.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {tab === "body" && kind !== "text" && (
          <BinaryResponse
            requestId={result.requestId}
            kind={kind}
            contentType={result.contentType}
            filename={result.filename ?? null}
            url={result.finalUrl}
            byteCount={result.bodyBytes}
            expanded={expanded}
            onToggleExpand={() => onToggleExpand?.()}
          />
        )}

        {tab === "body" && kind === "text" && (
          <>
            <div className="response-view-toolbar">
              {isJsonBody && (
                <div className="view-switch">
                  <button
                    className={`view-btn ${view === "pretty" ? "view-btn-active" : ""}`}
                    onClick={() => setView("pretty")}
                  >
                    Pretty
                  </button>
                  <button
                    className={`view-btn ${view === "raw" ? "view-btn-active" : ""}`}
                    onClick={() => setView("raw")}
                  >
                    Raw
                  </button>
                </div>
              )}

              <div className="response-tools">
                <button
                  className={`tool-btn ${wrap ? "tool-btn-active" : ""}`}
                  onClick={() => setWrap((w) => !w)}
                  disabled={!canWrap}
                  title={
                    canWrap
                      ? "Toggle line wrapping"
                      : "Line wrapping is unavailable for very large responses"
                  }
                >
                  <WrapText size={13} />
                  Wrap
                </button>
                <button className="tool-btn" onClick={copyBody} title="Copy response body">
                  {copied ? <Check size={13} /> : <Copy size={13} />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
            </div>

            {result.body === "" ? (
              <div className="response-empty-body">Empty response body</div>
            ) : isJsonBody && view === "pretty" && tooLargeToAutoPretty && !forcePretty ? (
              <div className="response-heavy">
                <p>
                  This response is {formatBytes(result.bodyBytes)}. It is shown raw to keep the
                  interface responsive.
                </p>
                <button className="tool-btn" onClick={() => setForcePretty(true)}>
                  Format anyway
                </button>
                <VirtualCodeView text={result.body} language="text" wrap={wrap && canWrap} />
              </div>
            ) : (
              <VirtualCodeView
                text={displayed}
                language={showPretty && prettyBody ? "json" : "text"}
                wrap={wrap && canWrap}
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}
