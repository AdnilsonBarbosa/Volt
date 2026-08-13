/**
 * Reading a data file.
 *
 * The awkward cases are the ones that come out of real spreadsheets — quoted
 * commas, CRLF, a BOM, semicolons in a European locale — so those are what
 * these cover.
 */
import { describe, expect, it } from "vitest";
import { DataError, describeDataSet, MAX_ROWS, parseDataFile } from "./data";

describe("CSV", () => {
  it("reads a header and its rows", () => {
    const data = parseDataFile("email,name\na@b.c,Ana\nd@e.f,Bea\n", "users.csv");

    expect(data.columns).toEqual(["email", "name"]);
    expect(data.rows).toEqual([
      { email: "a@b.c", name: "Ana" },
      { email: "d@e.f", name: "Bea" },
    ]);
    expect(data.name).toBe("users.csv");
  });

  it("keeps a comma inside a quoted field", () => {
    // Splitting on commas is exactly how this breaks, and an address column
    // breaks it on the first row.
    const data = parseDataFile('name,address\nAna,"12 Rua Nova, Praia"\n');
    expect(data.rows[0].address).toBe("12 Rua Nova, Praia");
  });

  it("keeps a newline inside a quoted field", () => {
    const data = parseDataFile('name,note\nAna,"line one\nline two"\n');
    expect(data.rows[0].note).toBe("line one\nline two");
    expect(data.rows).toHaveLength(1);
  });

  it("reads a doubled quote as one quote", () => {
    const data = parseDataFile('name\n"she said ""hi"""\n');
    expect(data.rows[0].name).toBe('she said "hi"');
  });

  it("handles the line endings Windows writes", () => {
    const data = parseDataFile("a,b\r\n1,2\r\n3,4\r\n");
    expect(data.rows).toEqual([
      { a: "1", b: "2" },
      { a: "3", b: "4" },
    ]);
  });

  it("ignores a byte order mark", () => {
    // Excel writes one, and without this the first column is named "﻿id".
    const data = parseDataFile("﻿id,name\n1,Ana\n");
    expect(data.columns).toEqual(["id", "name"]);
  });

  it("reads a semicolon-separated file", () => {
    // What a spreadsheet saves in a locale that uses the comma as a decimal.
    const data = parseDataFile("id;price\n1;9,99\n");
    expect(data.rows[0]).toEqual({ id: "1", price: "9,99" });
  });

  it("reads a tab-separated file", () => {
    const data = parseDataFile("id\tname\n1\tAna\n");
    expect(data.rows[0]).toEqual({ id: "1", name: "Ana" });
  });

  it("trims whitespace around unquoted values but not inside quoted ones", () => {
    const data = parseDataFile('a, b\n 1 ," 2 "\n');
    expect(data.columns).toEqual(["a", "b"]);
    expect(data.rows[0].a).toBe("1");
    expect(data.rows[0].b).toBe(" 2 ");
  });

  it("gives a nameless column a name rather than dropping it", () => {
    const data = parseDataFile("id,,name\n1,x,Ana\n");
    expect(data.columns).toEqual(["id", "column2", "name"]);
    expect(data.rows[0].column2).toBe("x");
  });

  it("fills a short row rather than leaving a variable undefined", () => {
    // A request that resolves on iteration 1 and fails as "unresolved" on
    // iteration 2 is the worst possible way to learn a row was short.
    const data = parseDataFile("a,b,c\n1,2\n");
    expect(data.rows[0]).toEqual({ a: "1", b: "2", c: "" });
  });

  it("ignores a trailing newline rather than adding an empty row", () => {
    expect(parseDataFile("a\n1\n\n").rows).toHaveLength(1);
  });
});

describe("JSON", () => {
  it("reads an array of objects", () => {
    const data = parseDataFile('[{"id":1,"name":"Ana"},{"id":2,"name":"Bea"}]', "users.json");
    expect(data.columns).toEqual(["id", "name"]);
    expect(data.rows[0]).toEqual({ id: "1", name: "Ana" });
  });

  it("reads a single object as one row", () => {
    expect(parseDataFile('{"id":7}').rows).toEqual([{ id: "7" }]);
  });

  it("turns every value into text, because that is what a variable is", () => {
    const data = parseDataFile('[{"n":1,"ok":true,"missing":null,"list":[1,2]}]');
    expect(data.rows[0]).toEqual({
      n: "1",
      ok: "true",
      missing: "",
      // Re-encoded rather than stringified loosely, so it stays valid JSON
      // when dropped into a body.
      list: "[1,2]",
    });
  });

  it("gives every row every column", () => {
    const data = parseDataFile('[{"a":1},{"b":2}]');
    expect(data.columns).toEqual(["a", "b"]);
    expect(data.rows).toEqual([
      { a: "1", b: "" },
      { a: "", b: "2" },
    ]);
  });

  it("says what is wrong with malformed JSON", () => {
    expect(() => parseDataFile('[{"a":1},]')).toThrow(DataError);
  });

  it("refuses an array of things that are not objects", () => {
    expect(() => parseDataFile("[1, 2, 3]")).toThrow(/not an object/);
  });
});

describe("refusals", () => {
  it("refuses an empty file", () => {
    expect(() => parseDataFile("   ")).toThrow(/empty/);
  });

  it("refuses a CSV with a header and nothing else", () => {
    expect(() => parseDataFile("a,b\n")).toThrow(/no rows/);
  });

  it("refuses a file with more rows than a run should take", () => {
    const rows = Array.from({ length: MAX_ROWS + 1 }, (_, i) => `${i}`).join("\n");
    expect(() => parseDataFile(`id\n${rows}`)).toThrow(new RegExp(String(MAX_ROWS)));
  });

  it("carries a hint the user can act on", () => {
    try {
      parseDataFile("a,b\n");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(DataError);
      expect((error as DataError).hint).not.toBe("");
    }
  });
});

describe("describing a data set", () => {
  it("says how many rows and which columns", () => {
    const data = parseDataFile("email,name\na,b\nc,d\n");
    expect(describeDataSet(data)).toBe("2 rows — email, name");
  });

  it("counts one row in the singular", () => {
    expect(describeDataSet(parseDataFile("a\n1\n"))).toBe("1 row — a");
  });

  it("does not list every column of a wide file", () => {
    const data = parseDataFile("a,b,c,d,e,f\n1,2,3,4,5,6\n");
    expect(describeDataSet(data)).toContain("+2 more");
  });
});
