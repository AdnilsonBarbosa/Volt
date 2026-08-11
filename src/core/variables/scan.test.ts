import { describe, expect, it } from "vitest";
import {
  applyCompletion,
  filterNames,
  lookupVariable,
  openBraceAt,
  scanVariables,
  segmentText,
  variableNames,
} from "./scan";
import type { Environment, EnvironmentVariable } from "../storage";

function variable(patch: Partial<EnvironmentVariable> & { name: string }): EnvironmentVariable {
  return {
    id: patch.name,
    value: "",
    secret: false,
    enabled: true,
    sortOrder: 0,
    ...patch,
  };
}

function environment(variables: EnvironmentVariable[], name = "Local"): Environment {
  return {
    id: "e1",
    workspaceId: "ws",
    name,
    sortOrder: 0,
    createdAt: 0,
    updatedAt: 0,
    variables,
  };
}

const sources = {
  environment: environment([
    variable({ name: "baseUrl", value: "http://localhost:8087/api" }),
    variable({ name: "numeroProcesso", value: "1" }),
    variable({ name: "token", secret: true }),
    variable({ name: "old", value: "x", enabled: false }),
  ]),
};

// ---------------------------------------------------------------------------
// Finding variables
// ---------------------------------------------------------------------------

describe("scanning", () => {
  it("finds every reference with its position", () => {
    const spans = scanVariables("{{baseUrl}}/pedido/{{numeroProcesso}}");

    expect(spans).toHaveLength(2);
    expect(spans[0]).toMatchObject({ name: "baseUrl", start: 0, end: 11 });
    expect(spans[1]).toMatchObject({ name: "numeroProcesso", start: 19 });
    // The positions must slice back to the original text.
    expect("{{baseUrl}}/pedido/{{numeroProcesso}}".slice(spans[1].start, spans[1].end)).toBe(
      "{{numeroProcesso}}",
    );
  });

  it("accepts whitespace inside the braces", () => {
    expect(scanVariables("{{ baseUrl }}")[0]).toMatchObject({ name: "baseUrl" });
  });

  it("ignores things that only look like a variable", () => {
    for (const input of ["{{}}", "{{ }}", "{ {a} }", "{{a", "a}}", "{{a b}}", "{{a$b}}"]) {
      expect(scanVariables(input), input).toEqual([]);
    }
  });

  it("finds nothing in ordinary text", () => {
    expect(scanVariables("https://api.example.com/users")).toEqual([]);
  });
});

describe("segmenting", () => {
  it("covers every character exactly once, in order", () => {
    const text = "{{baseUrl}}/pedido/{{numeroProcesso}}?x=1";
    const segments = segmentText(text);

    // The overlay is aligned to the input character by character; a dropped or
    // repeated character would shift every chip after it.
    expect(segments.map((s) => s.text).join("")).toBe(text);
    expect(segments.map((s) => s.kind)).toEqual(["variable", "text", "variable", "text"]);
  });

  it("handles a string that is only a variable", () => {
    expect(segmentText("{{token}}")).toEqual([
      { kind: "variable", text: "{{token}}", name: "token", start: 0 },
    ]);
  });

  it("handles empty and plain strings", () => {
    expect(segmentText("")).toEqual([]);
    expect(segmentText("plain")).toEqual([{ kind: "text", text: "plain" }]);
  });

  it("keeps adjacent variables apart", () => {
    const segments = segmentText("{{a}}{{b}}");
    expect(segments).toHaveLength(2);
    expect(segments.every((s) => s.kind === "variable")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Looking up
// ---------------------------------------------------------------------------

describe("lookup", () => {
  it("resolves a defined variable and names its environment", () => {
    const result = lookupVariable("baseUrl", sources);
    expect(result.state).toBe("resolved");
    expect(result.variable?.value).toBe("http://localhost:8087/api");
    expect(result.environmentName).toBe("Local");
  });

  it("reports a secret as such", () => {
    expect(lookupVariable("token", sources).state).toBe("secret");
  });

  it("reports an undefined variable as unresolved", () => {
    expect(lookupVariable("tipoDocumentoId", sources).state).toBe("unresolved");
  });

  it("treats a disabled variable as undefined, because it will not be sent", () => {
    expect(lookupVariable("old", sources).state).toBe("unresolved");
  });

  it("has nothing to resolve with when no environment is active", () => {
    expect(lookupVariable("baseUrl", { environment: null }).state).toBe("unresolved");
  });

  it("prefers a captured value over the environment, as the sender does", () => {
    const result = lookupVariable("baseUrl", {
      ...sources,
      captured: { baseUrl: { value: "http://staging", secret: false } },
    });

    expect(result.captured?.value).toBe("http://staging");
    expect(result.state).toBe("resolved");
  });

  it("marks a captured secret as secret", () => {
    const result = lookupVariable("session", {
      environment: null,
      captured: { session: { value: "abc", secret: true } },
    });
    expect(result.state).toBe("secret");
  });
});

describe("available names", () => {
  it("lists enabled variables and captures, sorted, without duplicates", () => {
    expect(
      variableNames({ ...sources, captured: { token: { value: "x", secret: true } } }),
    ).toEqual(["baseUrl", "numeroProcesso", "token"]);
  });

  it("is empty with no environment and no captures", () => {
    expect(variableNames({ environment: null })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------

describe("open braces", () => {
  it("opens as soon as {{ is typed", () => {
    expect(openBraceAt("{{", 2)).toEqual({ start: 0, query: "" });
  });

  it("carries what has been typed since", () => {
    expect(openBraceAt("http://{{tipo", 13)).toEqual({ start: 7, query: "tipo" });
  });

  it("closes once the braces are closed", () => {
    expect(openBraceAt("{{baseUrl}}", 11)).toBeNull();
  });

  it("says nothing when there is no open brace", () => {
    expect(openBraceAt("https://api", 11)).toBeNull();
  });

  it("stops when the text could not be a name", () => {
    expect(openBraceAt("{{a b", 5)).toBeNull();
  });

  it("only considers text before the caret", () => {
    // Caret sits right after `{{`, with a name already typed after it.
    expect(openBraceAt("{{name}}", 2)).toEqual({ start: 0, query: "" });
  });
});

describe("filtering", () => {
  const names = ["tipoDocumentoId", "tipoPedido", "baseUrl", "documentoTipo"];

  it("returns everything for an empty query", () => {
    expect(filterNames(names, "")).toEqual(names);
  });

  it("puts prefix matches before contains matches", () => {
    expect(filterNames(names, "tipo")).toEqual([
      "tipoDocumentoId",
      "tipoPedido",
      "documentoTipo",
    ]);
  });

  it("ignores case", () => {
    expect(filterNames(names, "BASE")).toEqual(["baseUrl"]);
  });

  it("returns nothing when there is no match", () => {
    expect(filterNames(names, "zzz")).toEqual([]);
  });
});

describe("accepting a suggestion", () => {
  it("completes the braces and puts the caret after them", () => {
    const brace = openBraceAt("{{tipo", 6)!;
    expect(applyCompletion("{{tipo", 6, brace, "tipoDocumentoId")).toEqual({
      text: "{{tipoDocumentoId}}",
      caret: 19,
    });
  });

  it("keeps the text around it", () => {
    const text = "http://{{base";
    const brace = openBraceAt(text, 13)!;
    expect(applyCompletion(text, 13, brace, "baseUrl").text).toBe("http://{{baseUrl}}");
  });

  it("does not double the braces the user already typed", () => {
    const text = "{{base}}";
    const brace = openBraceAt(text, 6)!;
    expect(applyCompletion(text, 6, brace, "baseUrl").text).toBe("{{baseUrl}}");
  });

  it("keeps what follows the caret", () => {
    const text = "{{base/pedido";
    const brace = openBraceAt(text, 6)!;
    expect(applyCompletion(text, 6, brace, "baseUrl").text).toBe("{{baseUrl}}/pedido");
  });
});
