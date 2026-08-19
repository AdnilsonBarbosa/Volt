import { describe, expect, it } from "vitest";
import { paramsFromUrl, splitUrl, urlFromParams } from "./urlSync";
import type { KeyValue } from "./types";

let counter = 0;
const makeRow = (key = "", value = ""): KeyValue => ({
  id: `row-${counter++}`,
  key,
  value,
  enabled: true,
});

const row = (key: string, value: string, enabled = true): KeyValue => ({
  ...makeRow(key, value),
  enabled,
});

const visible = (rows: KeyValue[]) =>
  rows.filter((r) => r.key !== "").map((r) => [r.key, r.value, r.enabled] as const);

describe("splitUrl", () => {
  it("handles a URL the user is still typing", () => {
    expect(splitUrl("localhost:300")).toEqual({ base: "localhost:300", query: "", hash: "" });
  });

  it("separates query and fragment", () => {
    expect(splitUrl("https://a.dev/x?b=1#frag")).toEqual({
      base: "https://a.dev/x",
      query: "b=1",
      hash: "#frag",
    });
  });
});

describe("paramsFromUrl", () => {
  it("creates rows from the query string", () => {
    const rows = paramsFromUrl("https://a.dev/s?q=fogo&page=2", [], makeRow);
    expect(visible(rows)).toEqual([
      ["q", "fogo", true],
      ["page", "2", true],
    ]);
  });

  it("keeps the row identity so typing does not lose focus", () => {
    const existing = [row("q", "vol")];
    const rows = paramsFromUrl("https://a.dev/s?q=fogo", existing, makeRow);
    expect(rows[0].id).toBe(existing[0].id);
    expect(rows[0].value).toBe("fogo");
  });

  it("drops enabled rows the user removed from the URL", () => {
    const rows = paramsFromUrl("https://a.dev/s?q=fogo", [row("q", "fogo"), row("page", "2")], makeRow);
    expect(visible(rows)).toEqual([["q", "fogo", true]]);
  });

  it("never discards disabled rows", () => {
    const rows = paramsFromUrl("https://a.dev/s?q=fogo", [row("debug", "1", false)], makeRow);
    expect(visible(rows)).toEqual([
      ["q", "fogo", true],
      ["debug", "1", false],
    ]);
  });

  it("decodes percent-encoded values", () => {
    const rows = paramsFromUrl("https://a.dev/s?filter=a%20b%26c", [], makeRow);
    expect(rows[0].value).toBe("a b&c");
  });

  it("always leaves one blank row to type into", () => {
    const rows = paramsFromUrl("https://a.dev/s?q=1", [], makeRow);
    expect(rows[rows.length - 1].key).toBe("");
  });

  it("clears the rows when the query string is removed", () => {
    const rows = paramsFromUrl("https://a.dev/s", [row("q", "fogo")], makeRow);
    expect(visible(rows)).toEqual([]);
  });
});

describe("urlFromParams", () => {
  it("writes enabled rows into the query string", () => {
    const url = urlFromParams("https://a.dev/s", [row("q", "fogo"), row("page", "2")]);
    expect(url).toBe("https://a.dev/s?q=fogo&page=2");
  });

  it("leaves out disabled and unnamed rows", () => {
    const url = urlFromParams("https://a.dev/s", [
      row("q", "fogo"),
      row("debug", "1", false),
      row("", "orphan"),
    ]);
    expect(url).toBe("https://a.dev/s?q=fogo");
  });

  it("removes the query string when nothing is active", () => {
    expect(urlFromParams("https://a.dev/s?q=fogo", [row("q", "fogo", false)])).toBe("https://a.dev/s");
  });

  it("preserves the fragment", () => {
    expect(urlFromParams("https://a.dev/s#top", [row("q", "1")])).toBe("https://a.dev/s?q=1#top");
  });

  it("encodes special characters", () => {
    expect(urlFromParams("https://a.dev/s", [row("filter", "a b&c")])).toBe(
      "https://a.dev/s?filter=a%20b%26c",
    );
  });

  it("works on a partially typed URL", () => {
    expect(urlFromParams("localhost:8080/api", [row("q", "1")])).toBe("localhost:8080/api?q=1");
  });
});

describe("round trip", () => {
  it("survives URL -> rows -> URL without drift", () => {
    const original = "https://a.dev/s?q=fogo&page=2";
    const rows = paramsFromUrl(original, [], makeRow);
    expect(urlFromParams(original, rows)).toBe(original);
  });

  it("survives rows -> URL -> rows without drift", () => {
    const rows = [row("q", "fogo"), row("page", "2")];
    const url = urlFromParams("https://a.dev/s", rows);
    expect(visible(paramsFromUrl(url, rows, makeRow))).toEqual([
      ["q", "fogo", true],
      ["page", "2", true],
    ]);
  });
});
