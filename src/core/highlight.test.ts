/**
 * Syntax highlighting.
 *
 * Asserted through a small helper that paints the token kinds back over the
 * text, so a failure shows what was coloured rather than a list of offsets.
 */
import { describe, expect, it } from "vitest";
import {
  lineStates,
  toLanguage,
  tokenizeLine,
  type CodeLanguage,
  type LineState,
} from "./highlight";

/** `paint("curl -X POST", "shell")` → the substrings of each kind. */
function paint(line: string, language: CodeLanguage, state: LineState = null) {
  const { tokens, next } = tokenizeLine(line, language, state);
  return {
    next,
    of: (kind: string) =>
      tokens.filter((t) => t.kind === kind).map((t) => line.slice(t.start, t.end)),
    kinds: tokens.map((t) => t.kind),
    tokens,
  };
}

describe("mapping the generators' language field", () => {
  it("knows the names the generators actually use", () => {
    expect(toLanguage("bash")).toBe("shell");
    expect(toLanguage("javascript")).toBe("javascript");
    expect(toLanguage("csharp")).toBe("csharp");
    expect(toLanguage("python")).toBe("python");
    expect(toLanguage("dart")).toBe("dart");
  });

  it("falls back to plain text rather than guessing", () => {
    expect(toLanguage("klingon")).toBe("text");
    expect(toLanguage(undefined)).toBe("text");
  });
});

describe("JSON", () => {
  it("tells a key from a string value", () => {
    const painted = paint('{"name": "Ana"}', "json");
    expect(painted.of("key")).toEqual(['"name"']);
    expect(painted.of("str")).toEqual(['"Ana"']);
  });

  it("colours numbers, booleans and null apart", () => {
    const painted = paint('{"n": 10, "ok": true, "x": null}', "json");
    expect(painted.of("num")).toEqual(["10"]);
    expect(painted.of("bool")).toEqual(["true"]);
    expect(painted.of("null")).toEqual(["null"]);
  });

  it("is not desynchronised by a quote inside a value", () => {
    const painted = paint('{"a": "she said \\"hi\\"", "b": 1}', "json");
    expect(painted.of("key")).toEqual(['"a"', '"b"']);
    expect(painted.of("num")).toEqual(["1"]);
  });
});

describe("the cURL command, which is the one that matters", () => {
  const command = `curl -X POST 'https://api.example.com/entrevistas' \\`;

  it("colours the flags", () => {
    expect(paint(command, "shell").of("flag")).toEqual(["-X"]);
  });

  it("colours curl itself as a keyword", () => {
    expect(paint(command, "shell").of("kw")).toEqual(["curl"]);
  });

  it("treats a plain URL argument as one string", () => {
    expect(paint(command, "shell").of("str")).toEqual([
      "'https://api.example.com/entrevistas'",
    ]);
  });

  it("reads the JSON body inside the quotes instead of one flat run", () => {
    // The complaint that started this: the document you actually read was a
    // single colour.
    const line = `  -d '{"idEntrevista": 5, "tipoServico": "PEPE", "ok": true}'`;
    const painted = paint(line, "shell");

    expect(painted.of("flag")).toEqual(["-d"]);
    expect(painted.of("key")).toEqual(['"idEntrevista"', '"tipoServico"', '"ok"']);
    expect(painted.of("str")).toEqual(["'", '"PEPE"', "'"]);
    expect(painted.of("num")).toEqual(["5"]);
    expect(painted.of("bool")).toEqual(["true"]);
  });

  it("leaves a header argument alone rather than pretending it is JSON", () => {
    const painted = paint(`  -H 'Content-Type: application/json'`, "shell");
    expect(painted.of("str")).toEqual(["'Content-Type: application/json'"]);
    expect(painted.of("key")).toEqual([]);
  });

  it("does not mistake a negative number for a flag", () => {
    expect(paint("echo -5", "shell").of("flag")).toEqual([]);
  });

  it("colours a comment to the end of the line", () => {
    expect(paint("curl x # send it", "shell").of("comment")).toEqual(["# send it"]);
  });
});

describe("a body spread over several lines", () => {
  const lines = [
    "curl -X POST 'https://api.dev/x' \\",
    `  -d '{`,
    `    "idEntrevista": 7,`,
    `    "tipo": "PEPE"`,
    `  }'`,
  ];

  it("carries the open string from one line to the next", () => {
    const states = lineStates(lines, "shell");

    expect(states[0]).toBeNull();
    expect(states[1]).toBeNull();
    // `json: true` is what lets a continuation line know what it is inside.
    expect(states[2]).toEqual({ open: "string", delim: "'", json: true });
    expect(states[3]).toEqual({ open: "string", delim: "'", json: true });
  });

  it("still reads the JSON on a continuation line", () => {
    const states = lineStates(lines, "shell");
    const painted = paint(lines[2], "shell", states[2]);

    expect(painted.of("key")).toEqual(['"idEntrevista"']);
    expect(painted.of("num")).toEqual(["7"]);
  });

  it("closes the string on the line that ends it", () => {
    const states = lineStates(lines, "shell");
    expect(states[4]).toEqual({ open: "string", delim: "'", json: true });
    expect(tokenizeLine(lines[4], "shell", states[4]).next).toBeNull();
  });
});

describe("the other languages", () => {
  it("colours JavaScript", () => {
    const painted = paint('const body = { amount: 10 };', "javascript");
    expect(painted.of("kw")).toEqual(["const"]);
    expect(painted.of("num")).toEqual(["10"]);
  });

  it("colours a JavaScript template literal across lines", () => {
    const lines = ["const q = `query {", "  me { id }", "}`;"];
    const states = lineStates(lines, "javascript");
    expect(states[1]).toEqual({ open: "string", delim: "`", json: false });
  });

  it("colours Python, including its own literals", () => {
    const painted = paint('payload = {"ok": True, "x": None}', "python");
    expect(painted.of("bool")).toEqual(["True"]);
    expect(painted.of("null")).toEqual(["None"]);
  });

  it("colours a Python triple-quoted string across lines", () => {
    const states = lineStates(['body = """', "line", '"""'], "python");
    expect(states[1]).toEqual({ open: "string", delim: '"""', json: false });
  });

  it("colours Go, including its nil", () => {
    const painted = paint("req, err := http.NewRequest(method, url, nil)", "go");
    expect(painted.of("null")).toEqual(["nil"]);
  });

  it("colours a block comment across lines", () => {
    const states = lineStates(["/* first", "second", "third */", "after"], "java");
    expect(states[1]).toEqual({ open: "comment" });
    expect(states[2]).toEqual({ open: "comment" });
    expect(states[3]).toBeNull();
  });
});

describe("plain text", () => {
  it("produces no tokens at all", () => {
    expect(tokenizeLine("anything at all", "text").tokens).toEqual([]);
  });

  it("costs no pass over the document", () => {
    expect(lineStates(["a", "b"], "text")).toEqual([]);
    expect(lineStates(["a", "b"], "json")).toEqual([]);
  });
});

describe("what the renderer relies on", () => {
  const cases: [string, CodeLanguage][] = [
    ['{"a": 1, "b": "two"}', "json"],
    [`curl -X POST 'https://x/y' -d '{"a":1}'`, "shell"],
    ["const a = `x`; // note", "javascript"],
    ['s = """abc"""  # note', "python"],
    ["/* a */ int x = 1;", "java"],
  ];

  it.each(cases)("never overlaps or runs past the line: %s", (line, language) => {
    const { tokens } = tokenizeLine(line, language);
    let previousEnd = 0;

    for (const token of tokens) {
      expect(token.start).toBeGreaterThanOrEqual(previousEnd);
      expect(token.end).toBeGreaterThan(token.start);
      expect(token.end).toBeLessThanOrEqual(line.length);
      previousEnd = token.end;
    }
  });

  it.each(cases)("loses no character of the line: %s", (line, language) => {
    const { tokens } = tokenizeLine(line, language);

    let rebuilt = "";
    let cursor = 0;
    for (const token of tokens) {
      rebuilt += line.slice(cursor, token.start) + line.slice(token.start, token.end);
      cursor = token.end;
    }
    rebuilt += line.slice(cursor);

    expect(rebuilt).toBe(line);
  });

  it("handles an empty line", () => {
    for (const language of ["json", "shell", "python", "text"] as CodeLanguage[]) {
      expect(tokenizeLine("", language).tokens).toEqual([]);
    }
  });
});
