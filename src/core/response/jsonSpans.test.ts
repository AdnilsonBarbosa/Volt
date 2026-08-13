import { describe, expect, it } from "vitest";
import {
  buildSpanIndex,
  findSpanAt,
  joinPath,
  spanText,
  suggestName,
} from "./jsonSpans";

/** The offset of the value that follows `"key":` in pretty-printed JSON. */
function offsetOfValue(text: string, key: string): number {
  const at = text.indexOf(`"${key}":`);
  if (at === -1) throw new Error(`key ${key} not in text`);
  const colon = text.indexOf(":", at);
  let i = colon + 1;
  while (text[i] === " ") i += 1;
  return i;
}

function pathAt(text: string, offset: number): string | null {
  const index = buildSpanIndex(text);
  return findSpanAt(index, offset)?.path ?? null;
}

describe("buildSpanIndex", () => {
  const sample = JSON.stringify(
    { access_token: "ABC123", user: { id: 77, name: "Ana" }, scopes: ["read", "write"] },
    null,
    2,
  );

  it("resolves a top-level value to its path", () => {
    expect(pathAt(sample, offsetOfValue(sample, "access_token"))).toBe("$.access_token");
  });

  it("resolves a nested value rather than its container", () => {
    expect(pathAt(sample, offsetOfValue(sample, "id"))).toBe("$.user.id");
  });

  it("resolves array elements by index", () => {
    const first = sample.indexOf('"read"');
    const second = sample.indexOf('"write"');
    expect(pathAt(sample, first)).toBe("$.scopes[0]");
    expect(pathAt(sample, second)).toBe("$.scopes[1]");
  });

  it("treats a right-click on the key as pointing at its value", () => {
    const keyAt = sample.indexOf('"access_token"') + 3;
    expect(pathAt(sample, keyAt)).toBe("$.access_token");
  });

  it("records the kind of each value", () => {
    const index = buildSpanIndex(sample);
    const kindOf = (path: string) => index.values.find((v) => v.path === path)?.kind;
    expect(kindOf("$.access_token")).toBe("string");
    expect(kindOf("$.user.id")).toBe("number");
    expect(kindOf("$.user")).toBe("object");
    expect(kindOf("$.scopes")).toBe("array");
    expect(kindOf("$")).toBe("object");
  });

  it("is not confused by strings containing braces, quotes or colons", () => {
    const text = JSON.stringify({ tricky: 'a{"b":1}c', after: "yes" }, null, 2);
    expect(pathAt(text, offsetOfValue(text, "after"))).toBe("$.after");
  });

  it("handles escaped quotes and backslashes inside keys and values", () => {
    const text = JSON.stringify({ 'we"ird': "back\\slash", plain: 1 }, null, 2);
    expect(pathAt(text, offsetOfValue(text, "plain"))).toBe("$.plain");
  });

  it("quotes path segments that are not plain identifiers", () => {
    const text = JSON.stringify({ "content-type": "json" }, null, 2);
    const index = buildSpanIndex(text);
    expect(index.values.some((v) => v.path === '$["content-type"]')).toBe(true);
  });

  it("indexes booleans and nulls", () => {
    const text = JSON.stringify({ ok: true, missing: null }, null, 2);
    expect(pathAt(text, offsetOfValue(text, "ok"))).toBe("$.ok");
    expect(pathAt(text, offsetOfValue(text, "missing"))).toBe("$.missing");
  });

  it("indexes arrays of objects", () => {
    const text = JSON.stringify({ items: [{ id: 1 }, { id: 2 }] }, null, 2);
    const index = buildSpanIndex(text);
    const paths = index.values.map((v) => v.path);
    expect(paths).toContain("$.items[0].id");
    expect(paths).toContain("$.items[1].id");
  });

  it("works on a compact document with no whitespace", () => {
    const text = '{"a":{"b":[10,20]}}';
    expect(pathAt(text, text.indexOf("20"))).toBe("$.a.b[1]");
  });

  it("reports malformed JSON as partial without throwing", () => {
    const index = buildSpanIndex('{"a": 1, "b":');
    expect(index.partial).toBe(true);
    expect(index.values.some((v) => v.path === "$.a")).toBe(true);
  });

  it("returns nothing useful for an empty document", () => {
    expect(buildSpanIndex("").values).toHaveLength(0);
  });

  it("does not treat __proto__ as anything special, it is just a key", () => {
    const text = '{"__proto__":{"polluted":true}}';
    const index = buildSpanIndex(text);
    expect(index.values.some((v) => v.path === "$.__proto__.polluted")).toBe(true);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe("spanText", () => {
  it("unquotes a string so a token is usable verbatim", () => {
    const text = JSON.stringify({ token: "ABC123" }, null, 2);
    const index = buildSpanIndex(text);
    const span = index.values.find((v) => v.path === "$.token")!;
    expect(spanText(text, span)).toBe("ABC123");
  });

  it("decodes escapes when copying a string", () => {
    const text = JSON.stringify({ q: 'say "hi"' }, null, 2);
    const index = buildSpanIndex(text);
    const span = index.values.find((v) => v.path === "$.q")!;
    expect(spanText(text, span)).toBe('say "hi"');
  });

  it("keeps objects and numbers as their JSON text", () => {
    const text = JSON.stringify({ n: 42, o: { a: 1 } }, null, 2);
    const index = buildSpanIndex(text);
    expect(spanText(text, index.values.find((v) => v.path === "$.n")!)).toBe("42");
    expect(spanText(text, index.values.find((v) => v.path === "$.o")!)).toContain('"a"');
  });
});

describe("suggestName", () => {
  it("suggests the last object key", () => {
    expect(suggestName("$.data.access_token")).toBe("access_token");
    expect(suggestName("$.token")).toBe("token");
  });

  it("falls back to the container name for an array element", () => {
    expect(suggestName("$.tokens[0]")).toBe("tokens");
  });

  it("handles quoted segments", () => {
    expect(suggestName('$["content-type"]')).toBe("content-type");
  });

  it("returns empty for the root", () => {
    expect(suggestName("$")).toBe("");
  });
});

describe("joinPath", () => {
  it("uses dots for identifiers and brackets for anything else", () => {
    expect(joinPath("$", "user")).toBe("$.user");
    expect(joinPath("$", 0)).toBe("$[0]");
    expect(joinPath("$", "content-type")).toBe('$["content-type"]');
  });
});
