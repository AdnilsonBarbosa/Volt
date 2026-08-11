/**
 * Shared scaffolding for reading a request out of source code.
 *
 * Nothing here executes anything. Snippets are pasted from untrusted places,
 * so they are only ever tokenised and pattern-matched — never evaluated by a
 * JavaScript engine, a shell, or anything else.
 *
 * A brace-matching scanner does the structural work; regexes are used only
 * inside a span that has already been isolated.
 */
import { nanoid } from "nanoid";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue } from "../../types";
import { emptyAuth, HTTP_METHODS } from "../../types";
import type { ImportWarning } from "../types";

export const row = (key: string, value: string): KeyValue => ({
  id: nanoid(8),
  key,
  value,
  enabled: true,
});

export interface ParsedCode {
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  auth: AuthConfig;
  warnings: ImportWarning[];
}

export function emptyParsed(scope: string): ParsedCode {
  return {
    method: "GET",
    url: "",
    params: [],
    headers: [],
    body: { type: "none", raw: "", form: [] },
    auth: emptyAuth(),
    warnings: [],
  };
  void scope;
}

export function asMethod(value: string): HttpMethod | null {
  const upper = value.trim().toUpperCase();
  return (HTTP_METHODS as readonly string[]).includes(upper) ? (upper as HttpMethod) : null;
}

// ---------------------------------------------------------------------------
// Scanning
// ---------------------------------------------------------------------------

/**
 * Reads a quoted string starting at `start`, honouring escapes.
 * Returns the decoded value and the index just past the closing quote.
 */
export function readString(text: string, start: number): { value: string; end: number } | null {
  const quote = text[start];
  if (quote !== '"' && quote !== "'" && quote !== "`") return null;

  let value = "";
  let i = start + 1;

  while (i < text.length) {
    const char = text[i];

    if (char === "\\") {
      const next = text[i + 1];
      switch (next) {
        case "n":
          value += "\n";
          break;
        case "r":
          value += "\r";
          break;
        case "t":
          value += "\t";
          break;
        case undefined:
          break;
        default:
          value += next;
      }
      i += 2;
      continue;
    }

    if (char === quote) return { value, end: i + 1 };
    value += char;
    i += 1;
  }

  return null;
}

/**
 * Finds the span of a bracketed region starting at `start`, which must be an
 * opening bracket. Strings inside are skipped so a brace in a JSON body does
 * not confuse the count.
 */
export function matchBracket(text: string, start: number): number {
  const open = text[start];
  const close = open === "{" ? "}" : open === "[" ? "]" : open === "(" ? ")" : null;
  if (close === null) return -1;

  let depth = 0;
  let i = start;

  while (i < text.length) {
    const char = text[i];

    if (char === '"' || char === "'" || char === "`") {
      const scanned = readString(text, i);
      if (!scanned) return -1;
      i = scanned.end;
      continue;
    }

    if (char === open) depth += 1;
    else if (char === close) {
      depth -= 1;
      if (depth === 0) return i;
    }

    i += 1;
  }

  return -1;
}

/** The first string literal after `index`, if one appears before a delimiter. */
export function nextString(text: string, index: number): { value: string; end: number } | null {
  let i = index;
  while (i < text.length && /[\s(,=]/.test(text[i])) i += 1;
  return readString(text, i);
}

/**
 * Reads an object literal into key/value pairs.
 *
 * Only string-valued entries are returned — a header whose value is a runtime
 * expression cannot be represented, and the caller reports that.
 */
export function readObjectPairs(
  text: string,
  openIndex: number,
): { pairs: { key: string; value: string }[]; dynamic: string[] } {
  const close = matchBracket(text, openIndex);
  const pairs: { key: string; value: string }[] = [];
  const dynamic: string[] = [];
  if (close === -1) return { pairs, dynamic };

  const inner = text.slice(openIndex + 1, close);
  let i = 0;

  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i += 1;
    if (i >= inner.length) break;

    // The key: quoted, or a bare identifier.
    let key: string;
    const quoted = readString(inner, i);
    if (quoted) {
      key = quoted.value;
      i = quoted.end;
    } else {
      const match = /^[A-Za-z_$][\w$-]*/.exec(inner.slice(i));
      if (!match) {
        i += 1;
        continue;
      }
      key = match[0];
      i += match[0].length;
    }

    while (i < inner.length && /[\s:]/.test(inner[i])) i += 1;

    const value = readString(inner, i);
    if (value) {
      pairs.push({ key, value: value.value });
      i = value.end;
      continue;
    }

    // Not a literal: skip the expression and note it.
    dynamic.push(key);
    let depth = 0;
    while (i < inner.length) {
      const char = inner[i];
      if (char === "{" || char === "[" || char === "(") depth += 1;
      if (char === "}" || char === "]" || char === ")") depth -= 1;
      if (char === "," && depth <= 0) break;
      i += 1;
    }
  }

  return { pairs, dynamic };
}

/** Splits a URL's query string into the params table. */
export function splitUrl(url: string): { url: string; params: KeyValue[] } {
  const index = url.indexOf("?");
  if (index === -1) return { url, params: [] };

  const params: KeyValue[] = [];
  for (const pair of url.slice(index + 1).split("&")) {
    if (pair === "") continue;
    const separator = pair.indexOf("=");
    const key = separator >= 0 ? pair.slice(0, separator) : pair;
    const value = separator >= 0 ? pair.slice(separator + 1) : "";
    params.push(row(decodeSafe(key), decodeSafe(value)));
  }
  return { url: url.slice(0, index), params };
}

function decodeSafe(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

/**
 * Moves an `Authorization` header into configured auth, so an imported snippet
 * lands in the Authorization tab rather than as a raw header.
 */
export function extractAuth(headers: KeyValue[]): { headers: KeyValue[]; auth: AuthConfig } {
  const index = headers.findIndex((h) => h.key.toLowerCase() === "authorization");
  if (index === -1) return { headers, auth: emptyAuth() };

  const value = headers[index].value;
  const remaining = headers.filter((_, i) => i !== index);

  const bearer = /^Bearer\s+(.+)$/i.exec(value);
  if (bearer) {
    return { headers: remaining, auth: { ...emptyAuth(), type: "bearer", token: bearer[1].trim() } };
  }

  const basic = /^Basic\s+(.+)$/i.exec(value);
  if (basic) {
    const decoded = decodeBase64(basic[1].trim());
    if (decoded && decoded.includes(":")) {
      const separator = decoded.indexOf(":");
      return {
        headers: remaining,
        auth: {
          ...emptyAuth(),
          type: "basic",
          username: decoded.slice(0, separator),
          password: decoded.slice(separator + 1),
        },
      };
    }
  }

  // An unrecognised scheme stays a header, which is still correct.
  return { headers, auth: emptyAuth() };
}

function decodeBase64(value: string): string | null {
  try {
    if (typeof atob === "function") return atob(value);
    return Buffer.from(value, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/** Decides the body type from the content type and the text itself. */
export function bodyFromRaw(raw: string, contentType: string): BodySpec {
  if (raw.trim() === "") return { type: "none", raw: "", form: [] };

  const lower = contentType.toLowerCase();
  if (lower.includes("x-www-form-urlencoded")) {
    const fields = raw
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const separator = pair.indexOf("=");
        return separator >= 0
          ? row(decodeSafe(pair.slice(0, separator)), decodeSafe(pair.slice(separator + 1)))
          : row(decodeSafe(pair), "");
      });
    return { type: "urlencoded", raw: "", form: fields };
  }

  if (lower.includes("json") || looksLikeJson(raw)) {
    return { type: "json", raw, form: [] };
  }

  return { type: "text", raw, form: [] };
}

export function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return /\{\{[^}]+\}\}/.test(trimmed);
  }
}

/** Turns a JS object literal source span into pretty JSON, when it is data. */
export function objectLiteralToJson(source: string): string | null {
  // Only literal data converts cleanly; anything with a call or an identifier
  // value is a runtime expression.
  if (/[A-Za-z_$][\w$]*\s*\(/.test(source)) return null;
  try {
    const normalized = source
      // Quote bare keys.
      .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
      // Single to double quotes.
      .replace(/'((?:[^'\\]|\\.)*)'/g, (_, inner: string) => JSON.stringify(inner.replace(/\\'/g, "'")))
      // Trailing commas.
      .replace(/,(\s*[}\]])/g, "$1");
    return JSON.stringify(JSON.parse(normalized), null, 2);
  } catch {
    return null;
  }
}
