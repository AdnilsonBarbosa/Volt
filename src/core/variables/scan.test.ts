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

function environment(
  variables: EnvironmentVariable[],
  name = "Local",
  id = "e1",
): Environment {
  return {
    id,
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

// ---------------------------------------------------------------------------
// Layers
//
// The arrangement Postman uses, and the answer to "I have two environments and
// cannot select both": a value that belongs to a collection lives on the
// collection, so two collections share one environment without switching.
// ---------------------------------------------------------------------------

describe("layers", () => {
  const globals = environment(
    [variable({ name: "userAgent", value: "Volt" }), variable({ name: "baseUrl", value: "https://everywhere" })],
    "Globals",
    "g1",
  );

  const shared = environment([variable({ name: "token", value: "t-123", secret: true })], "Dev", "e-dev");

  it("gives each collection its own baseUrl under one shared environment", () => {
    const collectionA = environment([variable({ name: "baseUrl", value: "https://a.dev" })], "A", "c-a");
    const collectionB = environment([variable({ name: "baseUrl", value: "https://b.dev" })], "B", "c-b");

    expect(lookupVariable("baseUrl", { globals, collection: collectionA, environment: shared }).variable?.value)
      .toBe("https://a.dev");
    expect(lookupVariable("baseUrl", { globals, collection: collectionB, environment: shared }).variable?.value)
      .toBe("https://b.dev");

    // And the shared value is the same for both — nothing was switched.
    for (const collection of [collectionA, collectionB]) {
      expect(lookupVariable("token", { globals, collection, environment: shared }).state).toBe("secret");
    }
  });

  it("resolves the environment over the collection over the globals", () => {
    const collection = environment([variable({ name: "baseUrl", value: "https://collection" })], "A", "c-a");
    const selected = environment([variable({ name: "baseUrl", value: "https://environment" })], "Dev", "e-dev");

    expect(lookupVariable("baseUrl", { globals, collection, environment: selected }).variable?.value)
      .toBe("https://environment");
    expect(lookupVariable("baseUrl", { globals, collection, environment: null }).variable?.value)
      .toBe("https://collection");
    expect(lookupVariable("baseUrl", { globals, environment: null }).variable?.value)
      .toBe("https://everywhere");
  });

  it("says which layer the value came from, so the chip can be read", () => {
    const collection = environment([variable({ name: "apiKey", value: "k" })], "A", "c-a");

    expect(lookupVariable("apiKey", { globals, collection, environment: shared }).environmentName)
      .toBe("Collection variables");
    expect(lookupVariable("userAgent", { globals, collection, environment: shared }).environmentName)
      .toBe("Globals");
    expect(lookupVariable("token", { globals, collection, environment: shared }).environmentName)
      .toBe("Dev");
  });

  it("falls through a disabled collection variable to the layer beneath", () => {
    const collection = environment(
      [variable({ name: "baseUrl", value: "https://off", enabled: false })],
      "A",
      "c-a",
    );

    const result = lookupVariable("baseUrl", { globals, collection, environment: null });
    expect(result.variable?.value).toBe("https://everywhere");
    expect(result.environmentName).toBe("Globals");
  });

  it("still lets a capture win over every layer", () => {
    const collection = environment([variable({ name: "baseUrl", value: "https://a.dev" })], "A", "c-a");

    const result = lookupVariable("baseUrl", {
      globals,
      collection,
      environment: shared,
      captured: { baseUrl: { value: "https://captured", secret: false } },
    });
    expect(result.captured?.value).toBe("https://captured");
  });
});

describe("available names", () => {
  it("lists enabled variables and captures, sorted, without duplicates", () => {
    expect(
      variableNames({ ...sources, captured: { token: { value: "x", secret: true } } }),
    ).toEqual(["baseUrl", "numeroProcesso", "token"]);
  });

  it("offers a name from any layer, and each one only once", () => {
    const names = variableNames({
      globals: environment([variable({ name: "userAgent" }), variable({ name: "baseUrl" })], "Globals", "g1"),
      collection: environment([variable({ name: "baseUrl" }), variable({ name: "apiKey" })], "A", "c-a"),
      environment: environment([variable({ name: "token" })], "Dev", "e-dev"),
    });

    expect(names).toEqual(["apiKey", "baseUrl", "token", "userAgent"]);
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
