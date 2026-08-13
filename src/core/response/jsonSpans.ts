/**
 * Where every value sits in a JSON document, by character offset.
 *
 * The response viewer renders JSON as virtualised *text*, not as a tree, so a
 * right-click lands on a token that knows nothing about its own position in the
 * document. This module supplies the missing half: scan the text once, record
 * the offset range and path of every value, and a click can then be resolved to
 * `$.user.id`.
 *
 * It is a scanner rather than `JSON.parse` because parsing throws the offsets
 * away, and offsets are the entire point. Nothing here evaluates anything: it
 * reads characters and builds strings.
 */

export type ValueKind = "string" | "number" | "boolean" | "null" | "object" | "array";

export interface ValueSpan {
  /** Offset of the value's first character. */
  start: number;
  /** Offset one past the value's last character. */
  end: number;
  /** JSON path, e.g. `$.user.id` or `$.items[0].name`. */
  path: string;
  kind: ValueKind;
}

export interface SpanIndex {
  /** Value ranges, in document order. */
  values: ValueSpan[];
  /**
   * Key ranges, each carrying the path of the value it names — right-clicking
   * `"access_token"` should offer the same thing as right-clicking its value.
   */
  keys: ValueSpan[];
  /** The scan stopped early: too many values, too deep, or malformed text. */
  partial: boolean;
}

/** Beyond this the index costs more memory than the feature is worth. */
const MAX_SPANS = 200_000;

/** Deep enough for any real payload; stops a hostile document exhausting the stack. */
const MAX_DEPTH = 200;

const EMPTY: SpanIndex = { values: [], keys: [], partial: true };

function isWhitespace(char: string): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r";
}

/** A key that needs no bracket quoting in a path. */
function isPlainKey(key: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key);
}

/** Appends one segment to a path, choosing dot or bracket form. */
export function joinPath(parent: string, segment: string | number): string {
  if (typeof segment === "number") return `${parent}[${segment}]`;
  if (isPlainKey(segment)) return `${parent}.${segment}`;
  return `${parent}[${JSON.stringify(segment)}]`;
}

/**
 * Indexes every value in a JSON document.
 *
 * Malformed or truncated text yields whatever was scanned before the problem
 * with `partial` set, rather than nothing — a response cut off at 50 MB is
 * still worth right-clicking in its readable part.
 */
export function buildSpanIndex(text: string): SpanIndex {
  if (text.length === 0) return EMPTY;

  const values: ValueSpan[] = [];
  const keys: ValueSpan[] = [];
  let index = 0;
  let partial = false;

  const skipWhitespace = () => {
    while (index < text.length && isWhitespace(text[index])) index += 1;
  };

  /** Reads a string literal starting at the opening quote, returning its text. */
  const readString = (): string | null => {
    if (text[index] !== '"') return null;
    index += 1;
    let out = "";

    while (index < text.length) {
      const char = text[index];

      if (char === "\\") {
        const next = text[index + 1];
        if (next === undefined) {
          index += 1;
          return null;
        }
        switch (next) {
          case "n":
            out += "\n";
            break;
          case "t":
            out += "\t";
            break;
          case "r":
            out += "\r";
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "u": {
            const hex = text.slice(index + 2, index + 6);
            if (/^[0-9a-fA-F]{4}$/.test(hex)) {
              out += String.fromCharCode(parseInt(hex, 16));
              index += 6;
              continue;
            }
            out += next;
            break;
          }
          default:
            // Covers `\"`, `\\`, `\/` and anything unexpected, taken literally.
            out += next;
        }
        index += 2;
        continue;
      }

      if (char === '"') {
        index += 1;
        return out;
      }

      out += char;
      index += 1;
    }

    return null; // Unterminated.
  };

  const record = (span: ValueSpan) => {
    if (values.length >= MAX_SPANS) {
      partial = true;
      return;
    }
    values.push(span);
  };

  /** Scans one value and returns whether it was well-formed. */
  const scanValue = (path: string, depth: number): boolean => {
    skipWhitespace();
    if (index >= text.length) return false;

    if (depth > MAX_DEPTH) {
      partial = true;
      return false;
    }

    const start = index;
    const char = text[index];

    // ---- object -----------------------------------------------------------
    if (char === "{") {
      index += 1;
      skipWhitespace();

      if (text[index] === "}") {
        index += 1;
        record({ start, end: index, path, kind: "object" });
        return true;
      }

      for (;;) {
        skipWhitespace();
        const keyStart = index;
        const key = readString();
        if (key === null) return false;
        const keyEnd = index;

        const childPath = joinPath(path, key);
        if (keys.length < MAX_SPANS) {
          keys.push({ start: keyStart, end: keyEnd, path: childPath, kind: "string" });
        }

        skipWhitespace();
        if (text[index] !== ":") return false;
        index += 1;

        if (!scanValue(childPath, depth + 1)) return false;

        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          record({ start, end: index, path, kind: "object" });
          return true;
        }
        return false;
      }
    }

    // ---- array ------------------------------------------------------------
    if (char === "[") {
      index += 1;
      skipWhitespace();

      if (text[index] === "]") {
        index += 1;
        record({ start, end: index, path, kind: "array" });
        return true;
      }

      let position = 0;
      for (;;) {
        if (!scanValue(joinPath(path, position), depth + 1)) return false;
        position += 1;

        skipWhitespace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          record({ start, end: index, path, kind: "array" });
          return true;
        }
        return false;
      }
    }

    // ---- string -----------------------------------------------------------
    if (char === '"') {
      if (readString() === null) return false;
      record({ start, end: index, path, kind: "string" });
      return true;
    }

    // ---- true / false / null ----------------------------------------------
    for (const [literal, kind] of [
      ["true", "boolean"],
      ["false", "boolean"],
      ["null", "null"],
    ] as const) {
      if (text.startsWith(literal, index)) {
        index += literal.length;
        record({ start, end: index, path, kind });
        return true;
      }
    }

    // ---- number -----------------------------------------------------------
    const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(index, index + 40));
    if (number) {
      index += number[0].length;
      record({ start, end: index, path, kind: "number" });
      return true;
    }

    return false;
  };

  const ok = scanValue("$", 0);
  if (!ok) partial = true;

  values.sort((a, b) => a.start - b.start || b.end - a.end);
  keys.sort((a, b) => a.start - b.start);

  return { values, keys, partial };
}

/**
 * The innermost value covering an offset, or the value a key names.
 *
 * "Innermost" matters: in `{"user":{"id":77}}` the offset of `77` sits inside
 * three spans, and only the smallest is the one the user pointed at.
 */
export function findSpanAt(index: SpanIndex, offset: number): ValueSpan | null {
  // Keys first. A key's range never overlaps a scalar value's, but it always
  // sits inside its containing object's range — so checking values first would
  // answer `$` for every click on a key.
  for (const key of index.keys) {
    if (key.start > offset) break;
    if (offset < key.end) return key;
  }

  let best: ValueSpan | null = null;

  // Sorted by start, so everything relevant begins at or before the offset.
  for (const span of index.values) {
    if (span.start > offset) break;
    if (offset < span.end) {
      if (!best || span.start >= best.start) best = span;
    }
  }

  return best;
}

/** The document text of a span — what `Copy Value` puts on the clipboard. */
export function spanText(text: string, span: ValueSpan): string {
  const raw = text.slice(span.start, span.end);
  if (span.kind !== "string") return raw;
  try {
    // A copied token must be usable verbatim, without its quotes.
    const parsed: unknown = JSON.parse(raw);
    return typeof parsed === "string" ? parsed : raw;
  } catch {
    return raw;
  }
}

/**
 * The last segment of a path, as a variable-name suggestion.
 *
 * `$.data.access_token` suggests `access_token`; an array element falls back to
 * the container's name so `$.tokens[0]` suggests `tokens`.
 */
export function suggestName(path: string): string {
  const match = /(?:\.([A-Za-z_$][A-Za-z0-9_$]*)|\["([^"]+)"\])(?:\[\d+\])*$/.exec(path);
  return match ? (match[1] ?? match[2] ?? "") : "";
}
