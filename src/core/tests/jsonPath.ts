/**
 * Reading one field out of a JSON response.
 *
 * A deliberately small path language — `data.items[0].id` — because the point
 * is to pull a token or an id out of a response, not to reimplement JSONPath.
 * It walks the parsed value with plain property access, so nothing here can
 * evaluate an expression or reach a prototype.
 */

/** Nothing was found, which is different from finding `null`. */
export const MISSING = Symbol("missing");

export type PathValue = unknown | typeof MISSING;

/** Keys that would reach the prototype chain rather than the data. */
const FORBIDDEN = new Set(["__proto__", "constructor", "prototype"]);

/**
 * Splits `data.items[0].id` into `["data", "items", "0", "id"]`.
 *
 * A leading `$` or `$.` is accepted because that is how these paths are usually
 * written down, and quoted segments (`data["odd key"]`) carry keys that contain
 * dots or brackets.
 */
export function parsePath(path: string): string[] {
  let text = path.trim();
  if (text.startsWith("$")) text = text.slice(1);
  if (text.startsWith(".")) text = text.slice(1);
  if (text === "") return [];

  const segments: string[] = [];
  let current = "";
  let index = 0;

  const flush = () => {
    if (current !== "") {
      segments.push(current);
      current = "";
    }
  };

  while (index < text.length) {
    const char = text[index];

    if (char === ".") {
      flush();
      index += 1;
      continue;
    }

    if (char === "[") {
      flush();
      const close = text.indexOf("]", index);
      if (close === -1) {
        // Unclosed: treat the rest as a literal key rather than guessing.
        current = text.slice(index);
        break;
      }

      let inner = text.slice(index + 1, close).trim();
      if (
        (inner.startsWith('"') && inner.endsWith('"')) ||
        (inner.startsWith("'") && inner.endsWith("'"))
      ) {
        inner = inner.slice(1, -1);
      }
      segments.push(inner);
      index = close + 1;
      continue;
    }

    current += char;
    index += 1;
  }

  flush();
  return segments;
}

/** Follows a path through a parsed JSON value. */
export function readPath(value: unknown, path: string): PathValue {
  const segments = parsePath(path);
  if (segments.length === 0) return value;

  let current: unknown = value;

  for (const segment of segments) {
    if (current === null || current === undefined) return MISSING;
    if (FORBIDDEN.has(segment)) return MISSING;

    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index)) return MISSING;
      // A negative index counts from the end, which is how people ask for the
      // last element of a list.
      const at = index < 0 ? current.length + index : index;
      if (at < 0 || at >= current.length) return MISSING;
      current = current[at];
      continue;
    }

    if (typeof current !== "object") return MISSING;

    const record = current as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(record, segment)) return MISSING;
    current = record[segment];
  }

  return current;
}

/**
 * How a value reads in an assertion message or a captured variable.
 *
 * Strings stay as they are — a captured token must be usable verbatim — and
 * anything structured becomes compact JSON.
 */
export function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null) return "null";
  if (value === undefined) return "";
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return String(value);
  }
}
