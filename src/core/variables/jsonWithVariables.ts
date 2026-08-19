/**
 * Validating and formatting JSON that still has `{{variables}}` in it.
 *
 * A request body is written before its variables are resolved, so this is
 * routine and correct:
 *
 * ```json
 * { "idEntrevista": {{idEntrevista}}, "tipo": "PEPE" }
 * ```
 *
 * and it is not valid JSON. A plain `JSON.parse` stops at the first `{` of the
 * placeholder and reports a missing `}` — an error about a character the user
 * typed on purpose, pointing at the wrong problem. Marking the most ordinary
 * body in an API client as broken is worse than not checking at all.
 *
 * So the placeholders are masked before parsing. Two maskings, because the two
 * jobs need different things:
 *
 * * **Validation** replaces each placeholder with `null` padded to exactly the
 *   same length, so every offset in a parse error still points at the right
 *   character of the original text.
 * * **Formatting** replaces each placeholder that is *not already inside a
 *   string* with a sentinel string, so it survives `JSON.parse` and
 *   `JSON.stringify` and can be put back afterwards.
 *
 * Nothing here rewrites what is stored or sent. Resolution happens in Rust.
 */
import { scanVariables, type VariableSpan } from "./scan";

/**
 * Where the string literals are, so a placeholder inside one can be told from
 * a placeholder standing in for a value.
 *
 * `"{{base}}/users"` is already valid JSON and must be left exactly alone;
 * `"id": {{id}}` is not, and is the case this whole file exists for.
 */
function stringRegions(text: string): { start: number; end: number }[] {
  const regions: { start: number; end: number }[] = [];
  let start = -1;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];

    if (start === -1) {
      if (char === '"') start = i;
      continue;
    }

    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === '"') {
      regions.push({ start, end: i });
      start = -1;
    }
  }

  return regions;
}

const insideAString = (span: VariableSpan, regions: { start: number; end: number }[]): boolean =>
  regions.some((region) => span.start > region.start && span.end <= region.end);

/**
 * Replaces every placeholder with `null`, padded to the same length.
 *
 * The padding is the point: a same-length mask means an offset reported by the
 * JSON parser is an offset into the text the user is looking at. The shortest
 * placeholder the scanner recognises is `{{a}}`, five characters, so `null`
 * always fits.
 *
 * Masking inside a string is harmless — `"{{base}}/x"` becomes `"null   /x"`,
 * which is still a string of the same length.
 */
export function maskForValidation(text: string): string {
  const spans = scanVariables(text);
  if (spans.length === 0) return text;

  let out = "";
  let cursor = 0;

  for (const span of spans) {
    out += text.slice(cursor, span.start);
    out += "null".padEnd(span.end - span.start, " ");
    cursor = span.end;
  }

  return out + text.slice(cursor);
}

export interface JsonProblem {
  /** Offset into the original text, or -1 when the parser named none. */
  position: number;
  /** Short, and never quoting the document. */
  message: string;
}

/**
 * Turns a `JSON.parse` failure into something showable.
 *
 * V8 writes two different messages, and **one of them inlines the whole
 * document** — which here is the *masked* one, so showing it verbatim would
 * put `null` in front of a user who wrote `{{idEntrevista}}` and send them
 * looking for a bug that is not there. Neither shape is ever passed through.
 *
 *   Expected double-quoted property name in JSON at position 8 (line 1 …)
 *   Unexpected token '}', "{"a": null , "b": }" is not valid JSON
 */
function problemFrom(error: unknown): JsonProblem {
  const raw = error instanceof Error ? error.message : String(error);
  const at = /at position (\d+)/.exec(raw);

  const message =
    /^(.*?) in JSON at position \d+/.exec(raw)?.[1] ??
    /^(Unexpected token .+?),/.exec(raw)?.[1] ??
    /^(Unexpected end of JSON input)/.exec(raw)?.[1] ??
    "Invalid JSON";

  return { position: at ? Number(at[1]) : -1, message };
}

/**
 * Whether the text is JSON once its variables are resolved.
 *
 * Empty text is not a problem — an empty body is a choice, not a mistake.
 */
export function checkJsonWithVariables(text: string): JsonProblem | null {
  if (text.trim() === "") return null;

  try {
    JSON.parse(maskForValidation(text));
    return null;
  } catch (error) {
    return problemFrom(error);
  }
}

export const isJsonWithVariables = (text: string): boolean =>
  checkJsonWithVariables(text) === null;

/**
 * A sentinel no real document is going to contain.
 *
 * Checked against the text anyway and lengthened until it is absent, because
 * "no real document" is exactly the assumption that eventually costs someone
 * their body.
 */
function sentinelPrefix(text: string): string {
  let prefix = "__FOGO_VAR_";
  while (text.includes(prefix)) prefix += "_";
  return prefix;
}

/**
 * Re-indents JSON without disturbing its variables.
 *
 * Returns null when the text is not JSON even with the variables resolved —
 * the caller says so rather than silently producing something else.
 */
export function formatJsonWithVariables(text: string, indent: number | undefined): string | null {
  if (text.trim() === "") return text;

  const spans = scanVariables(text);
  const regions = stringRegions(text);
  const prefix = sentinelPrefix(text);

  // Only the placeholders standing in for a value are swapped. One already
  // inside a string is part of that string and survives the round trip as it
  // is.
  const swapped: VariableSpan[] = [];
  let masked = "";
  let cursor = 0;

  for (const span of spans) {
    if (insideAString(span, regions)) continue;

    masked += text.slice(cursor, span.start);
    masked += `"${prefix}${swapped.length}__"`;
    cursor = span.end;
    swapped.push(span);
  }
  masked += text.slice(cursor);

  let value: unknown;
  try {
    value = JSON.parse(masked);
  } catch {
    return null;
  }

  let formatted = JSON.stringify(value, null, indent);

  // Longest first, so `__FOGO_VAR_1__` is never eaten by `__FOGO_VAR_11__`.
  for (let i = swapped.length - 1; i >= 0; i -= 1) {
    formatted = formatted.split(`"${prefix}${i}__"`).join(swapped[i].text);
  }

  return formatted;
}
