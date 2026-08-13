/**
 * JSON that still has its variables in it.
 *
 * The body at the centre of these is the real one that exposed the bug: a
 * numeric id supplied by a variable, which is not valid JSON and is not
 * supposed to be.
 */
import { describe, expect, it } from "vitest";
import {
  checkJsonWithVariables,
  formatJsonWithVariables,
  isJsonWithVariables,
  maskForValidation,
} from "./jsonWithVariables";

const REAL_BODY = `{
  "idEntrevista": {{idEntrevista}},
  "tipoServico": "PEPE",
  "utilizador": "teste.api",
  "detalhesServico": {
    "declaracao_honra": true,
    "competencias_informaticas": ["Word", "Excel"],
    "experiencias_profissionais": [
      { "empresa": "Empresa Teste", "data_inicio": "2024-01-01" }
    ]
  }
}`;

describe("validating", () => {
  it("accepts a variable standing in for a number", () => {
    // `JSON.parse` stops at position 21 with "Expected property name or '}'",
    // which is the whole reason this module exists.
    expect(() => JSON.parse(REAL_BODY)).toThrow();
    expect(isJsonWithVariables(REAL_BODY)).toBe(true);
  });

  it("accepts a variable in every position a value can take", () => {
    for (const body of [
      '{"n": {{count}}}',
      '{"b": {{flag}}}',
      '{"a": [{{one}}, {{two}}]}',
      '{"nested": {"deep": {{value}}}}',
      '{"s": "{{baseUrl}}/users"}',
      '{"{{keyName}}": 1}',
      '{"mixed": "a {{x}} b", "raw": {{y}}}',
    ]) {
      expect(isJsonWithVariables(body), body).toBe(true);
    }
  });

  it("accepts a body with no variables at all", () => {
    expect(isJsonWithVariables('{"amount": 10}')).toBe(true);
  });

  it("treats an empty body as fine rather than broken", () => {
    expect(checkJsonWithVariables("")).toBeNull();
    expect(checkJsonWithVariables("   \n ")).toBeNull();
  });

  it("still catches JSON that is genuinely broken", () => {
    expect(isJsonWithVariables('{"a": 1,}')).toBe(false);
    expect(isJsonWithVariables('{"a" 1}')).toBe(false);
    expect(isJsonWithVariables("{")).toBe(false);
    expect(isJsonWithVariables('{"a": "unterminated}')).toBe(false);
  });

  it("catches a broken document that also has variables in it", () => {
    expect(isJsonWithVariables('{"id": {{id}},}')).toBe(false);
  });

  it("refuses an unquoted variable used as a key, which is not valid either way", () => {
    expect(isJsonWithVariables("{{{key}}: 1}")).toBe(false);
  });

  it("reports the position in the text the user is looking at", () => {
    // The mask is the same length as what it replaces, so an offset from the
    // parser still points at the right character of the original.
    const body = '{"id": {{idEntrevista}}, "b" 1, "c": 2}';
    const problem = checkJsonWithVariables(body)!;

    expect(problem).not.toBeNull();
    expect(problem.position).toBeGreaterThan(0);
    // Points at the `1` that should have been preceded by a colon.
    expect(body.slice(problem.position, problem.position + 1)).toBe("1");
  });

  it("copes when the parser names no position at all", () => {
    // V8 omits the offset for short documents and inlines them instead.
    const problem = checkJsonWithVariables('{"a": {{v}}, "b": }')!;
    expect(problem).not.toBeNull();
    expect(problem.position).toBe(-1);
  });

  it("never shows the mask to the user", () => {
    // The message must not quote the masked document — a user who wrote
    // `{{v}}` must never be shown `null` and sent hunting for it.
    const problem = checkJsonWithVariables('{"a": {{v}}, "b": }')!;

    expect(problem.message).not.toContain("null");
    expect(problem.message).not.toContain('"a"');
    expect(problem.message.length).toBeLessThan(80);
    expect(problem.message).toBe("Unexpected token '}'");
  });

  it("keeps the parser's own words when it gives a position", () => {
    const problem = checkJsonWithVariables('{"a": 1,}')!;
    expect(problem.message).toBe("Expected double-quoted property name");
    expect(problem.position).toBe(8);
  });
});

describe("the mask", () => {
  it("keeps the text exactly the same length", () => {
    const masked = maskForValidation(REAL_BODY);
    expect(masked).toHaveLength(REAL_BODY.length);
    expect(masked).not.toContain("{{");
  });

  it("pads to the width of the placeholder it replaced", () => {
    expect(maskForValidation('{"a": {{x}}}')).toBe('{"a": null }');
    expect(maskForValidation('{"a": {{idEntrevista}}}')).toBe('{"a": null            }');
  });

  it("leaves text without variables untouched", () => {
    expect(maskForValidation('{"a": 1}')).toBe('{"a": 1}');
  });
});

describe("formatting", () => {
  it("re-indents without disturbing the variables", () => {
    const formatted = formatJsonWithVariables(REAL_BODY, 2)!;

    expect(formatted).toContain('"idEntrevista": {{idEntrevista}}');
    expect(formatted).toContain('"tipoServico": "PEPE"');
    expect(isJsonWithVariables(formatted)).toBe(true);
  });

  it("minifies without disturbing them either", () => {
    const minified = formatJsonWithVariables('{\n  "id": {{id}}\n}', undefined)!;
    expect(minified).toBe('{"id":{{id}}}');
  });

  it("keeps a variable that is part of a string inside its quotes", () => {
    const formatted = formatJsonWithVariables('{"url":"{{baseUrl}}/users"}', 2)!;
    expect(formatted).toContain('"url": "{{baseUrl}}/users"');
  });

  it("handles several variables without swapping them around", () => {
    const formatted = formatJsonWithVariables(
      '{"a":{{one}},"b":{{two}},"c":{{three}}}',
      undefined,
    )!;
    expect(formatted).toBe('{"a":{{one}},"b":{{two}},"c":{{three}}}');
  });

  it("keeps more than ten variables in the right order", () => {
    // `__VOLT_VAR_1__` must not be eaten while replacing `__VOLT_VAR_11__`.
    const pairs = Array.from({ length: 12 }, (_, i) => `"k${i}":{{v${i}}}`).join(",");
    const formatted = formatJsonWithVariables(`{${pairs}}`, undefined)!;

    for (let i = 0; i < 12; i += 1) {
      expect(formatted, `v${i}`).toContain(`"k${i}":{{v${i}}}`);
    }
  });

  it("survives a document that already contains the sentinel text", () => {
    const body = '{"note":"__VOLT_VAR_0__","id":{{id}}}';
    const formatted = formatJsonWithVariables(body, undefined)!;

    expect(formatted).toContain('"note":"__VOLT_VAR_0__"');
    expect(formatted).toContain('"id":{{id}}');
  });

  it("returns null for something that is not JSON either way", () => {
    expect(formatJsonWithVariables('{"a": 1,}', 2)).toBeNull();
    expect(formatJsonWithVariables("not json at all", 2)).toBeNull();
  });

  it("leaves an empty body alone", () => {
    expect(formatJsonWithVariables("", 2)).toBe("");
  });

  it("does not mistake a brace inside a string for structure", () => {
    const body = '{"text":"a } b","id":{{id}}}';
    expect(isJsonWithVariables(body)).toBe(true);
    expect(formatJsonWithVariables(body, undefined)).toBe('{"text":"a } b","id":{{id}}}');
  });

  it("handles an escaped quote before a variable", () => {
    const body = '{"quote":"she said \\"hi\\"","id":{{id}}}';
    expect(isJsonWithVariables(body)).toBe(true);
    expect(formatJsonWithVariables(body, undefined)).toContain("{{id}}");
  });
});
