/**
 * Finding `{{variables}}` in a string, and saying what state each one is in.
 *
 * Pure and shared: the URL bar, every key/value cell, the auth fields and the
 * body editor all highlight from this, so a variable can never look resolved
 * in one place and missing in another.
 *
 * Nothing here rewrites text. Highlighting is presentation; the stored request
 * keeps `{{baseUrl}}/pedido/{{numeroProcesso}}` exactly as typed.
 */
import type { Environment, EnvironmentVariable } from "../storage";

/**
 * Matches `{{ name }}`.
 *
 * The same name syntax the Rust resolver accepts — letters, digits, `_`, `-`
 * and `.` — so what is highlighted is exactly what will be substituted.
 */
export const VARIABLE_PATTERN = /\{\{\s*([\w.-]+)\s*\}\}/g;

export type VariableState = "resolved" | "unresolved" | "secret";

export interface VariableSpan {
  /** Index of the first `{`. */
  start: number;
  /** Index just past the final `}`. */
  end: number;
  /** The name inside, trimmed. */
  name: string;
  /** The whole `{{ name }}` as written. */
  text: string;
}

/** Every variable reference in a string, in order, without resolving anything. */
export function scanVariables(text: string): VariableSpan[] {
  const spans: VariableSpan[] = [];
  if (!text.includes("{{")) return spans;

  VARIABLE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = VARIABLE_PATTERN.exec(text)) !== null) {
    spans.push({
      start: match.index,
      end: match.index + match[0].length,
      name: match[1],
      text: match[0],
    });
  }

  return spans;
}

/**
 * Splits a string into plain runs and variable runs.
 *
 * Used by the highlight overlay, which has to render every character exactly
 * once and in order — a gap would shift the text away from the input beneath.
 */
export type Segment =
  | { kind: "text"; text: string }
  | { kind: "variable"; text: string; name: string; start: number };

export function segmentText(text: string): Segment[] {
  const spans = scanVariables(text);
  if (spans.length === 0) return text === "" ? [] : [{ kind: "text", text }];

  const segments: Segment[] = [];
  let cursor = 0;

  for (const span of spans) {
    if (span.start > cursor) {
      segments.push({ kind: "text", text: text.slice(cursor, span.start) });
    }
    segments.push({
      kind: "variable",
      text: span.text,
      name: span.name,
      start: span.start,
    });
    cursor = span.end;
  }

  if (cursor < text.length) segments.push({ kind: "text", text: text.slice(cursor) });
  return segments;
}

// ---------------------------------------------------------------------------
// Looking a variable up
// ---------------------------------------------------------------------------

export interface Lookup {
  state: VariableState;
  /** The stored variable, when the environment defines one. */
  variable: EnvironmentVariable | null;
  /** Set when the value came from a response capture rather than storage. */
  captured: { value: string; secret: boolean } | null;
  /** Name of the environment that defines it, for the tooltip. */
  environmentName: string | null;
}

export interface LookupSources {
  environment: Environment | null;
  /** Values captured from responses, by name. */
  captured?: Record<string, { value: string; secret: boolean }>;
}

/**
 * Resolves one name the way the sender would.
 *
 * Captures win over the environment, which is what the backend does when it
 * merges runtime variables over the environment set.
 */
export function lookupVariable(name: string, sources: LookupSources): Lookup {
  const captured = sources.captured?.[name];
  if (captured) {
    return {
      state: captured.secret ? "secret" : "resolved",
      variable: null,
      captured,
      environmentName: null,
    };
  }

  const variable =
    sources.environment?.variables.find((v) => v.name === name && v.enabled) ?? null;

  if (!variable) {
    return { state: "unresolved", variable: null, captured: null, environmentName: null };
  }

  return {
    state: variable.secret ? "secret" : "resolved",
    variable,
    captured: null,
    environmentName: sources.environment?.name ?? null,
  };
}

/** Names a user could pick from, for autocomplete. */
export function variableNames(sources: LookupSources): string[] {
  const names = new Set<string>();
  for (const variable of sources.environment?.variables ?? []) {
    if (variable.enabled && variable.name !== "") names.add(variable.name);
  }
  for (const name of Object.keys(sources.captured ?? {})) names.add(name);
  return [...names].sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// Autocomplete
// ---------------------------------------------------------------------------

export interface OpenBrace {
  /** Index of the first `{` of the `{{`. */
  start: number;
  /** What has been typed after it, which filters the list. */
  query: string;
}

/**
 * Whether the caret sits inside an unclosed `{{`, and what has been typed.
 *
 * Returns null when there is nothing to complete: no `{{` before the caret,
 * one that is already closed, or a query containing characters a name cannot
 * hold (so `{{a }` stops offering suggestions).
 */
export function openBraceAt(text: string, caret: number): OpenBrace | null {
  const before = text.slice(0, caret);
  const start = before.lastIndexOf("{{");
  if (start === -1) return null;

  const query = before.slice(start + 2);
  // A closed pair, or a name that could never be valid, means we are no longer
  // completing this one.
  if (query.includes("}") || !/^[\w.-]*$/.test(query)) return null;

  return { start, query };
}

/** Filters names by what has been typed, prefix matches first. */
export function filterNames(names: string[], query: string): string[] {
  if (query === "") return names;
  const lower = query.toLowerCase();

  const prefix: string[] = [];
  const contains: string[] = [];

  for (const name of names) {
    const candidate = name.toLowerCase();
    if (candidate.startsWith(lower)) prefix.push(name);
    else if (candidate.includes(lower)) contains.push(name);
  }

  return [...prefix, ...contains];
}

/**
 * The text and caret position after accepting a suggestion.
 *
 * Replaces from the `{{` up to the caret, and closes the braces — including
 * when the user had already typed the closing pair, so accepting never leaves
 * `{{name}}}}` behind.
 */
export function applyCompletion(
  text: string,
  caret: number,
  brace: OpenBrace,
  name: string,
): { text: string; caret: number } {
  const inserted = `{{${name}}}`;
  // Swallow a closing pair the user typed themselves.
  const after = text.slice(caret);
  const tail = after.startsWith("}}") ? after.slice(2) : after;

  return {
    text: text.slice(0, brace.start) + inserted + tail,
    caret: brace.start + inserted.length,
  };
}
