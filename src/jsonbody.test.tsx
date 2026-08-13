/**
 * A JSON body with `{{variables}}` in it, through the editor.
 *
 * The body in these tests is the real one that exposed the bug: an id supplied
 * by a variable, where JSON wants a number. `JSON.parse` stops at the first
 * brace of the placeholder and reports a missing `}` at position 21 — an error
 * about a character the author typed deliberately.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "./components/ui/Toast";
import { BodyTab } from "./components/request/BodyTab";
import type { BodySpec } from "./core/types";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const WITH_VARIABLE = `{
  "idEntrevista": {{idEntrevista}},
  "tipoServico": "PEPE",
  "utilizador": "teste.api"
}`;

function renderBody(raw: string) {
  const onChange = vi.fn();
  const body: BodySpec = { type: "json", raw, form: [] };
  render(
    <ToastProvider>
      <BodyTab body={body} onChange={onChange} />
    </ToastProvider>,
  );
  return onChange;
}

/** The coloured spans the editor actually painted, by kind. */
const painted = (kind: string) =>
  [...document.querySelectorAll<HTMLElement>(`.cm-content .jk-${kind}`)].map(
    (el) => el.textContent,
  );

describe("the colours in the body editor", () => {
  it("colours an ordinary JSON body", async () => {
    renderBody('{"amount": 10, "ok": true, "note": "hi"}');

    await waitFor(() => expect(painted("key")).toContain('"amount"'));
    expect(painted("num")).toContain("10");
    expect(painted("bool")).toContain("true");
    expect(painted("str")).toContain('"hi"');
  });

  it("keeps colouring everything after a variable", async () => {
    // The bug: `lezer-json` produces an error node at the `{{` and another for
    // every token after it, so the rest of the body lost its colour entirely
    // and the variable itself went red.
    renderBody(WITH_VARIABLE);

    await waitFor(() => expect(painted("key")).toContain('"idEntrevista"'));
    // These come *after* the variable, which is the whole point.
    expect(painted("key")).toContain('"tipoServico"');
    expect(painted("key")).toContain('"utilizador"');
    expect(painted("str")).toContain('"PEPE"');
    expect(painted("str")).toContain('"teste.api"');
  });

  it("colours a value that is only a variable as neither string nor number", async () => {
    renderBody('{"id": {{id}}}');

    await waitFor(() => expect(painted("key")).toContain('"id"'));
    // It is a placeholder, not a literal — `variableHighlighter` marks it.
    expect(painted("str")).not.toContain("{{id}}");
    expect(painted("num")).not.toContain("{{id}}");
  });

  it("still colours a string that contains a variable", async () => {
    renderBody('{"url": "{{baseUrl}}/users"}');

    // CodeMirror splits the string mark around the variable's own mark, so
    // this arrives as several spans — all of them still string-coloured, with
    // the variable chip nested inside. Joined, they are the whole string.
    await waitFor(() => expect(painted("str").length).toBeGreaterThan(0));
    expect(painted("str").join("")).toBe('"{{baseUrl}}/users"');
    expect(
      [...document.querySelectorAll(".cm-content .cm-variable")].map((el) => el.textContent),
    ).toContain("{{baseUrl}}");
  });
});

describe("a JSON body that still has its variables", () => {
  it("is not marked invalid", async () => {
    renderBody(WITH_VARIABLE);

    // Whatever else happens, this must never appear for this body.
    await waitFor(() => expect(screen.getByRole("button", { name: "Format" })).toBeTruthy());
    expect(screen.queryByText("Invalid JSON")).toBeNull();
  });

  it("formats without losing the variable", async () => {
    const user = userEvent.setup();
    const onChange = renderBody('{"idEntrevista":{{idEntrevista}},"tipoServico":"PEPE"}');

    await user.click(screen.getByRole("button", { name: "Format" }));

    expect(onChange).toHaveBeenCalled();
    const next = onChange.mock.calls.at(-1)![0] as BodySpec;
    expect(next.raw).toContain("{{idEntrevista}}");
    expect(next.raw).toContain('"tipoServico": "PEPE"');
    expect(next.raw).toContain("\n");
  });

  it("minifies without losing it either", async () => {
    const user = userEvent.setup();
    const onChange = renderBody(WITH_VARIABLE);

    await user.click(screen.getByRole("button", { name: "Minify" }));

    const next = onChange.mock.calls.at(-1)![0] as BodySpec;
    expect(next.raw).toBe(
      '{"idEntrevista":{{idEntrevista}},"tipoServico":"PEPE","utilizador":"teste.api"}',
    );
  });

  it("says so when the body is broken for a reason that is not a variable", async () => {
    renderBody('{"idEntrevista": {{idEntrevista}},}');

    await waitFor(() => expect(screen.getByText("Invalid JSON")).toBeTruthy());
  });

  it("refuses to format a body that is broken either way", async () => {
    const user = userEvent.setup();
    const onChange = renderBody('{"a": {{v}},}');

    await user.click(screen.getByRole("button", { name: "Format" }));

    expect(onChange).not.toHaveBeenCalled();
    expect(await screen.findByText(/cannot format/i)).toBeTruthy();
  });

  it("still marks a plainly broken body as invalid", async () => {
    renderBody('{"a" 1}');
    await waitFor(() => expect(screen.getByText("Invalid JSON")).toBeTruthy());
  });

  it("leaves an ordinary body alone", async () => {
    const user = userEvent.setup();
    const onChange = renderBody('{"amount":10}');

    await waitFor(() => expect(screen.queryByText("Invalid JSON")).toBeNull());
    await user.click(screen.getByRole("button", { name: "Format" }));

    const next = onChange.mock.calls.at(-1)![0] as BodySpec;
    expect(JSON.parse(next.raw)).toEqual({ amount: 10 });
  });
});
