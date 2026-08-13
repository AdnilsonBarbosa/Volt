/**
 * GraphQL bodies.
 *
 * The query and the variables are two documents that have to stay two
 * documents all the way through: the editor, the generated code, and a round
 * trip through Postman's format. Joining them into one JSON payload happens in
 * Rust, immediately before sending — see `http::graphql`.
 */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ToastProvider } from "./components/ui/Toast";
import { BodyTab } from "./components/request/BodyTab";
import { normalize } from "./core/codegen/normalize";
import { generateCode } from "./core/codegen";
import { postmanFormat } from "./core/export/postman";
import { parseImport } from "./core/import/detect";
import { describeRequest } from "./core/docs/describe";
import { emptyAuth, type BodySpec, type RequestSpec } from "./core/types";
import type { ExportRequest, ExportTree } from "./core/export";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const QUERY = "query($id: ID!) {\n  user(id: $id) {\n    name\n  }\n}";
const VARIABLES = '{"id": "42"}';

const graphqlBody: BodySpec = {
  type: "graphql",
  raw: QUERY,
  form: [],
  graphqlVariables: VARIABLES,
};

function request(patch: Partial<RequestSpec> = {}): RequestSpec {
  return {
    id: "r1",
    name: "Find user",
    method: "POST",
    url: "https://api.example.com/graphql",
    params: [],
    headers: [],
    body: graphqlBody,
    auth: emptyAuth(),
    timeoutMs: 30_000,
    followRedirects: true,
    ...patch,
  };
}

// ---------------------------------------------------------------------------
// The editor
// ---------------------------------------------------------------------------

describe("the GraphQL body editor", () => {
  function renderTab(body: BodySpec) {
    const onChange = vi.fn();
    render(
      <ToastProvider>
        <BodyTab body={body} onChange={onChange} />
      </ToastProvider>,
    );
    return onChange;
  }

  it("offers GraphQL as a body type", () => {
    renderTab({ type: "none", raw: "", form: [] });
    expect(screen.getByRole("button", { name: "GraphQL" })).toBeTruthy();
  });

  it("switches to GraphQL without discarding what was typed as JSON", async () => {
    const user = userEvent.setup();
    const onChange = renderTab({ type: "json", raw: '{"a":1}', form: [] });

    await user.click(screen.getByRole("button", { name: "GraphQL" }));

    // Only the type changes. A body switched by accident must be recoverable
    // by switching back, which it is not if the text is cleared on the way.
    expect(onChange).toHaveBeenCalledWith({ type: "graphql", raw: '{"a":1}', form: [] });
  });

  it("shows the query and the variables as two panes", () => {
    renderTab(graphqlBody);

    expect(screen.getByText("Query")).toBeTruthy();
    expect(screen.getByText("Variables")).toBeTruthy();
    expect(screen.getByLabelText<HTMLTextAreaElement>("GraphQL query").value).toBe(QUERY);
  });

  it("writes what is typed in the query pane back as the query", async () => {
    const user = userEvent.setup();
    const onChange = renderTab({ type: "graphql", raw: "", form: [], graphqlVariables: "" });

    await user.type(screen.getByLabelText("GraphQL query"), "{{ me }");

    expect(onChange).toHaveBeenCalled();
    const last = onChange.mock.calls.at(-1)![0] as BodySpec;
    expect(last.type).toBe("graphql");
  });
});

// ---------------------------------------------------------------------------
// Generated code
// ---------------------------------------------------------------------------

describe("generated code for a GraphQL request", () => {
  it("posts one JSON document holding the query and the variables", () => {
    const body = normalize(request(), { mode: "keep" }).body;

    expect(body.kind).toBe("json");
    const payload = JSON.parse(body.raw) as { query: string; variables: unknown };
    expect(payload.query).toBe(QUERY);
    expect(payload.variables).toEqual({ id: "42" });
  });

  it("sends an empty variables object when none were written", () => {
    const spec = request({ body: { ...graphqlBody, graphqlVariables: "" } });
    const payload = JSON.parse(normalize(spec, { mode: "keep" }).body.raw) as {
      variables: unknown;
    };
    expect(payload.variables).toEqual({});
  });

  it("keeps the document valid when the variables hold a placeholder", () => {
    // `{"id": {{userId}}}` is not JSON. The generated code still has to parse.
    const spec = request({
      body: { ...graphqlBody, graphqlVariables: '{"id": {{userId}}}' },
    });
    const raw = normalize(spec, { mode: "keep" }).body.raw;
    expect(() => JSON.parse(raw)).not.toThrow();
  });

  it("emits a body for every language, not an empty request", () => {
    for (const id of ["shell", "javascript", "python"]) {
      const output = generateCode(request(), id, { mode: "keep" }).code;
      expect(output, id).toContain("user(id: $id)");
    }
  });

  it("produces nothing when there is no query", () => {
    const spec = request({ body: { ...graphqlBody, raw: "   " } });
    expect(normalize(spec, { mode: "keep" }).body.kind).toBe("none");
  });
});

// ---------------------------------------------------------------------------
// Postman
// ---------------------------------------------------------------------------

function tree(body: BodySpec): ExportTree {
  const exported: ExportRequest = {
    name: "Find user",
    method: "POST",
    url: "https://api.example.com/graphql",
    params: [],
    headers: [],
    body,
    auth: emptyAuth(),
  };
  return { name: "Test API", description: "", folders: [], requests: [exported], variables: [] };
}

describe("the Postman round trip", () => {
  it("exports the two halves into Postman's own graphql shape", () => {
    const rendered = JSON.parse(postmanFormat.render(tree(graphqlBody))) as {
      item: { request: { body: { mode: string; graphql: { query: string; variables: string } } } }[];
    };

    const body = rendered.item[0].request.body;
    expect(body.mode).toBe("graphql");
    expect(body.graphql.query).toBe(QUERY);
    expect(body.graphql.variables).toBe(VARIABLES);
  });

  it("reads a GraphQL body back as GraphQL rather than as raw JSON", () => {
    const result = parseImport(postmanFormat.render(tree(graphqlBody)));
    const imported = result.collections[0].requests[0];

    expect(imported.body.type).toBe("graphql");
    expect(imported.body.raw).toBe(QUERY);
    expect(imported.body.graphqlVariables).toBe(VARIABLES);
  });

  it("does not import a GraphQL body that has no query", () => {
    const collection = {
      info: { name: "X", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
      item: [
        {
          name: "Broken",
          request: {
            method: "POST",
            url: "https://api.example.com/graphql",
            body: { mode: "graphql", graphql: { query: "", variables: "{}" } },
          },
        },
      ],
    };

    const result = parseImport(JSON.stringify(collection));
    expect(result.collections[0].requests[0].body.type).toBe("none");
    expect(result.warnings.some((w) => w.message.includes("no query"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Documentation
// ---------------------------------------------------------------------------

describe("documented GraphQL requests", () => {
  it("describe the query and the variables separately", () => {
    const doc = describeRequest(
      {
        name: "Find user",
        method: "POST",
        url: "https://api.example.com/graphql",
        params: [],
        headers: [],
        body: graphqlBody,
        auth: emptyAuth(),
      },
      [],
      new Set<string>(),
    );

    expect(doc.body.kind).toBe("graphql");
    expect(doc.body.label).toBe("GraphQL");
    expect(doc.body.text).toBe(QUERY);
    expect(doc.body.variables).toBe(VARIABLES);
  });
});
