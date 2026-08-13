/**
 * A run, written down.
 *
 * A run that only exists on screen cannot be attached to a ticket, compared
 * with yesterday's, or dropped into a build. Two forms: JSON for anything that
 * will read it back, and a single self-contained HTML file for a person.
 *
 * **Only the identity of each request is included** — name, path, method and
 * the *unresolved* URL. Never headers, never bodies, never an Authorization
 * tab. A report is something people share, and everything in this file is
 * written on the assumption that it will be.
 */
import type { RunRecord, RunSummary } from "./types";

export interface RunReport {
  title: string;
  /** ISO 8601, in the machine's own zone offset. */
  startedAt: string;
  summary: RunSummary;
  /** How many passes over the list. 1 unless a data file drove it. */
  iterations: number;
  /** The data file's name, when one was used. */
  dataFile: string | null;
  records: ReportRecord[];
}

export interface ReportRecord {
  name: string;
  path: string;
  iteration: number;
  method: string;
  /** As written, with `{{variables}}` intact — a resolved one can carry a token. */
  url: string;
  status: number | null;
  durationMs: number;
  outcome: string;
  error: string | null;
  assertions: { name: string; passed: boolean; message?: string }[];
}

export interface ReportInput {
  title: string;
  startedAt: number;
  summary: RunSummary;
  iterations: number;
  dataFile: string | null;
  records: RunRecord[];
}

export function buildReport(input: ReportInput): RunReport {
  return {
    title: input.title,
    startedAt: new Date(input.startedAt).toISOString(),
    summary: input.summary,
    iterations: input.iterations,
    dataFile: input.dataFile,
    records: input.records.map((record) => ({
      name: record.item.name,
      path: record.item.path,
      iteration: record.item.iteration ?? 1,
      // A record for a request that could not even be loaded has no spec.
      method: record.item.request?.method ?? "",
      url: record.item.request?.url ?? "",
      status: record.status,
      durationMs: record.durationMs,
      outcome: record.outcome,
      error: record.error,
      assertions: record.assertions.map((assertion) => ({
        name: assertion.name,
        passed: assertion.passed,
        ...(assertion.message ? { message: assertion.message } : {}),
      })),
    })),
  };
}

export function toJson(report: RunReport): string {
  return JSON.stringify(report, null, 2);
}

/** Escapes text for HTML. The report is built from user data throughout. */
function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * One HTML file with nothing outside it.
 *
 * No stylesheet, no script, no font, no image: a report that fetches anything
 * is a report that renders differently — or leaks that it was opened — on a
 * machine that is not this one.
 */
export function toHtml(report: RunReport): string {
  const rows = report.records
    .map((record) => {
      const assertions = record.assertions
        .map(
          (assertion) =>
            `<li class="${assertion.passed ? "pass" : "fail"}">${escape(assertion.name)}${
              assertion.message ? ` — ${escape(assertion.message)}` : ""
            }</li>`,
        )
        .join("");

      return `<tr class="row-${record.outcome}">
    <td><span class="badge badge-${record.outcome}">${record.outcome}</span></td>
    <td>${report.iterations > 1 ? record.iteration : ""}</td>
    <td><div class="name">${escape(record.name)}</div><div class="path">${escape(record.path)}</div></td>
    <td class="method">${escape(record.method)}</td>
    <td class="url">${escape(record.url)}</td>
    <td class="num">${record.status ?? "—"}</td>
    <td class="num">${record.durationMs} ms</td>
    <td>${
      assertions || record.error
        ? `<ul class="assertions">${assertions}${
            record.error ? `<li class="fail">${escape(record.error)}</li>` : ""
          }</ul>`
        : "—"
    }</td>
  </tr>`;
    })
    .join("\n");

  const { summary } = report;
  const verdict = summary.failed > 0 ? "failed" : "passed";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(report.title)} — Volt run report</title>
<style>
  :root { color-scheme: light dark; --bg:#fff; --fg:#1a1a1a; --muted:#666; --line:#e4e4e7;
          --pass:#15803d; --fail:#b91c1c; --skip:#a16207; --raised:#fafafa; }
  @media (prefers-color-scheme: dark) {
    :root { --bg:#141416; --fg:#ececf1; --muted:#9a9aa5; --line:#2a2a30;
            --pass:#4ade80; --fail:#f87171; --skip:#fbbf24; --raised:#1c1c20; }
  }
  * { box-sizing: border-box; }
  body { margin:0; padding:32px; background:var(--bg); color:var(--fg);
         font:14px/1.5 -apple-system, "Segoe UI", Roboto, sans-serif; }
  h1 { margin:0 0 4px; font-size:20px; }
  .meta { color:var(--muted); font-size:13px; margin-bottom:24px; }
  .totals { display:flex; flex-wrap:wrap; gap:12px; margin-bottom:24px; }
  .total { padding:12px 16px; border:1px solid var(--line); border-radius:8px;
           background:var(--raised); min-width:96px; }
  .total b { display:block; font-size:22px; font-weight:600; }
  .total span { color:var(--muted); font-size:12px; }
  .verdict-passed b { color:var(--pass); } .verdict-failed b { color:var(--fail); }
  /* A wide table must scroll inside itself, never the page. */
  .scroll { overflow-x:auto; border:1px solid var(--line); border-radius:8px; }
  table { border-collapse:collapse; width:100%; min-width:840px; }
  th { text-align:left; font-weight:500; color:var(--muted); font-size:12px;
       padding:10px 12px; border-bottom:1px solid var(--line); white-space:nowrap; }
  td { padding:10px 12px; border-bottom:1px solid var(--line); vertical-align:top; }
  tr:last-child td { border-bottom:none; }
  .name { font-weight:500; }
  .path, .url { color:var(--muted); font-size:12px; }
  .url, .method { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size:12px; }
  .num { text-align:right; white-space:nowrap; font-variant-numeric: tabular-nums; }
  .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px;
           text-transform:uppercase; letter-spacing:.03em; }
  .badge-passed { background:color-mix(in srgb, var(--pass) 18%, transparent); color:var(--pass); }
  .badge-failed { background:color-mix(in srgb, var(--fail) 18%, transparent); color:var(--fail); }
  .badge-skipped { background:color-mix(in srgb, var(--skip) 18%, transparent); color:var(--skip); }
  .assertions { margin:0; padding-left:16px; font-size:12px; }
  .pass { color:var(--pass); } .fail { color:var(--fail); }
  footer { margin-top:24px; color:var(--muted); font-size:12px; }
</style>
</head>
<body>
<h1>${escape(report.title)}</h1>
<p class="meta">${escape(report.startedAt)}${
    report.dataFile ? ` · data: ${escape(report.dataFile)}` : ""
  }${report.iterations > 1 ? ` · ${report.iterations} iterations` : ""}</p>

<div class="totals">
  <div class="total verdict-${verdict}"><b>${summary.passed}</b><span>passed</span></div>
  <div class="total verdict-${summary.failed > 0 ? "failed" : "passed"}"><b>${summary.failed}</b><span>failed</span></div>
  ${summary.skipped > 0 ? `<div class="total"><b>${summary.skipped}</b><span>skipped</span></div>` : ""}
  <div class="total"><b>${summary.total}</b><span>total</span></div>
  <div class="total"><b>${(summary.durationMs / 1000).toFixed(1)}s</b><span>duration</span></div>
</div>

<div class="scroll">
<table>
  <thead><tr>
    <th>Result</th><th>#</th><th>Request</th><th>Method</th><th>URL</th>
    <th class="num">Status</th><th class="num">Time</th><th>Checks</th>
  </tr></thead>
  <tbody>
${rows}
  </tbody>
</table>
</div>

<footer>Generated by Volt. URLs are shown as written, with variables unresolved — no credentials are included.</footer>
</body>
</html>`;
}
