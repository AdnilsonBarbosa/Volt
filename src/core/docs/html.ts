/**
 * A collection as a single HTML page.
 *
 * Self-contained: the styles are inline and there is no script, so the file
 * works from a hard drive, an intranet share or an email attachment, and can be
 * opened by somebody who has never heard of Fogo.
 *
 * There is no script on purpose. A generated document that executes anything is
 * a liability, and everything here is static content.
 */
import { allRequests, exportableVariables, type ExportFormat, type ExportTree } from "../export";
import { WITHHELD } from "../redact";
import { describeRequest, type DocRequest, type DocRow } from "./describe";

/**
 * Escapes text for HTML.
 *
 * Applied to every value that reaches the page — request names, URLs, bodies
 * and headers are all user content, and a body containing `<script>` must
 * appear as text rather than run.
 */
function escape(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE = `
:root {
  color-scheme: light dark;
  --bg: #ffffff; --fg: #1c1e21; --muted: #6b7280; --line: #e5e7eb;
  --code-bg: #f6f7f9; --accent: #3b78e7;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #16181c; --fg: #e6e8eb; --muted: #9aa1ab; --line: #2a2e35;
    --code-bg: #1e2126; --accent: #6c9ef8;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; padding: 40px 24px; background: var(--bg); color: var(--fg);
  font: 15px/1.65 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
}
main { max-width: 860px; margin: 0 auto; }
h1 { font-size: 28px; margin: 0 0 6px; }
h2 { font-size: 20px; margin: 40px 0 12px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
h3 { font-size: 16px; margin: 28px 0 8px; }
p { margin: 0 0 12px; }
a { color: var(--accent); }
code, pre { font-family: ui-monospace, "Cascadia Code", Consolas, monospace; font-size: 13px; }
code { background: var(--code-bg); padding: 1px 5px; border-radius: 4px; }
pre {
  background: var(--code-bg); padding: 12px 14px; border-radius: 8px;
  overflow-x: auto; margin: 0 0 14px;
}
pre code { background: none; padding: 0; }
table { border-collapse: collapse; width: 100%; margin: 0 0 16px; display: block; overflow-x: auto; }
th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--line); vertical-align: top; }
th { font-size: 12px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--muted); font-weight: 600; }
.method { font-weight: 700; font-family: ui-monospace, monospace; }
.GET { color: #2f8f4e; } .POST { color: #b8860b; } .PUT { color: #3b78e7; }
.PATCH { color: #8b5cf6; } .DELETE { color: #d14343; }
.url { word-break: break-all; }
.muted { color: var(--muted); }
.toc { list-style: none; padding: 0; margin: 0 0 8px; }
.toc li { padding: 3px 0; }
.label { font-weight: 600; font-size: 13px; margin: 14px 0 6px; }
footer { margin-top: 48px; padding-top: 14px; border-top: 1px solid var(--line); color: var(--muted); font-size: 13px; }
`;

function table(title: string, rows: DocRow[]): string {
  if (rows.length === 0) return "";

  const body = rows
    .map(
      (row) => `<tr>
        <td><code>${escape(row.key)}</code></td>
        <td>${row.value ? `<code>${escape(row.value)}</code>` : "&mdash;"}</td>
        <td>${row.required ? "Yes" : "No"}</td>
        <td>${escape(row.description) || "&mdash;"}</td>
      </tr>`,
    )
    .join("\n");

  return `<p class="label">${escape(title)}</p>
    <table>
      <thead><tr><th>Name</th><th>Value</th><th>Required</th><th>Description</th></tr></thead>
      <tbody>${body}</tbody>
    </table>`;
}

function section(request: DocRequest): string {
  const parts: string[] = [
    `<h3 id="${escape(request.slug)}">${escape(request.name)}</h3>`,
    `<p><span class="method ${escape(request.method)}">${escape(request.method)}</span>
      <code class="url">${escape(request.url)}</code></p>`,
  ];

  if (request.description) parts.push(`<p>${escape(request.description)}</p>`);
  if (request.auth) parts.push(`<p class="muted">Authorization: ${escape(request.auth)}</p>`);

  parts.push(table("Query parameters", request.params));
  parts.push(table("Headers", request.headers));

  if (request.body.kind !== "none") {
    parts.push(`<p class="label">Body (${escape(request.body.label)})</p>`);
    if (request.body.rows.length > 0) {
      parts.push(table("Fields", request.body.rows));
    } else if (request.body.text) {
      parts.push(`<pre><code>${escape(request.body.text)}</code></pre>`);
    }
    if (request.body.variables) {
      parts.push(
        `<p class="label">Variables</p><pre><code>${escape(request.body.variables)}</code></pre>`,
      );
    }
  }

  if (request.expectations.length > 0) {
    parts.push(
      `<p class="label">Expected response</p><ul>${request.expectations
        .map((expectation) => `<li>${escape(expectation)}</li>`)
        .join("")}</ul>`,
    );
  }

  parts.push(
    `<p class="label">Example</p><pre><code>${escape(request.example)}</code></pre>`,
  );

  return parts.filter((part) => part !== "").join("\n");
}

export const htmlFormat: ExportFormat = {
  id: "html",
  label: "Documentation (HTML)",
  extension: ".html",
  description: "One self-contained page. Opens in any browser, no server needed.",

  render(tree: ExportTree): string {
    const taken = new Set<string>();
    const requests = allRequests(tree).map((entry) =>
      describeRequest(entry.request, entry.path, taken),
    );

    const variables = exportableVariables(tree).filter((v) => v.enabled && v.name !== "");
    const variablesTable =
      variables.length === 0
        ? ""
        : `<h2>Variables</h2>
           <table>
             <thead><tr><th>Name</th><th>Value</th></tr></thead>
             <tbody>${variables
               .map(
                 (variable) => `<tr>
                   <td><code>${escape(variable.name)}</code></td>
                   <td>${
                     variable.secret
                       ? `<span class="muted">${WITHHELD}</span>`
                       : variable.value
                         ? `<code>${escape(variable.value)}</code>`
                         : "&mdash;"
                   }</td>
                 </tr>`,
               )
               .join("")}</tbody>
           </table>`;

    const toc =
      requests.length === 0
        ? "<p>This collection has no requests yet.</p>"
        : `<h2>Endpoints</h2>
           <ul class="toc">${requests
             .map(
               (request) =>
                 `<li><span class="method ${escape(request.method)}">${escape(request.method)}</span>
                    <a href="#${escape(request.slug)}">${escape(request.name)}</a>${
                      request.path.length > 0
                        ? ` <span class="muted">— ${escape(request.path.join(" / "))}</span>`
                        : ""
                    }</li>`,
             )
             .join("")}</ul>`;

    const sections: string[] = [];
    let currentGroup: string | null = null;
    for (const request of requests) {
      const group = request.path.join(" / ");
      if (group !== currentGroup) {
        currentGroup = group;
        sections.push(`<h2>${escape(group === "" ? tree.name : group)}</h2>`);
      }
      sections.push(section(request));
    }

    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(tree.name)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>${escape(tree.name)}</h1>
${tree.description ? `<p>${escape(tree.description)}</p>` : ""}
${variablesTable}
${toc}
${sections.join("\n")}
<footer>Generated by Fogo. Credentials are never included.</footer>
</main>
</body>
</html>
`;
  },
};
