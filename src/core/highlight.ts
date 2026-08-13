/**
 * Syntax highlighting for the code preview.
 *
 * Pure: text in, spans out. No DOM, no HTML — the caller turns tokens into
 * React elements, so nothing here can inject anything into the document.
 *
 * The generators have always declared a `language`, and nothing read it: the
 * preview asked for `"text"` and every snippet came out one colour. The part
 * that matters most is the body — a cURL command is mostly a URL and a JSON
 * document, and the document is the thing anyone actually reads. So a quoted
 * string whose contents are JSON is tokenised **as JSON, inside the quotes**.
 *
 * Tokenising is per line, because the view is virtualised and only renders the
 * lines you can see. Strings and block comments span lines, so each line is
 * given the state the previous one left behind — computed in a single pass
 * over the document, once per change.
 */

export type TokenKind =
  | "key"
  | "str"
  | "num"
  | "bool"
  | "null"
  | "comment"
  | "kw"
  | "flag"
  | "punc";

export interface Token {
  /** Offset within the line. */
  start: number;
  end: number;
  kind: TokenKind;
}

export type CodeLanguage =
  | "json"
  | "shell"
  | "javascript"
  | "python"
  | "php"
  | "go"
  | "java"
  | "csharp"
  | "dart"
  | "text";

/**
 * What a line leaves open for the next one.
 *
 * `json` records that the open string is being read as a JSON document, which
 * a continuation line cannot work out for itself — `"idEntrevista": 7,` looks
 * like nothing in particular until you know what it is inside.
 */
export type LineState =
  | { open: "string"; delim: string; json: boolean }
  | { open: "comment" }
  | null;

export const INITIAL_STATE: LineState = null;

interface StringRule {
  delim: string;
  /** Whether a backslash escapes the next character. */
  escape: boolean;
  /** Whether it may run past the end of the line. */
  multiline: boolean;
}

interface LanguageRules {
  strings: StringRule[];
  lineComments: string[];
  blockComment?: [string, string];
  keywords: Set<string>;
  /** `-X`, `--digest`: a word starting with a dash, at the start of an argument. */
  flags: boolean;
  /** Tokenise a quoted string as JSON when its contents look like JSON. */
  embeddedJson: boolean;
}

const words = (list: string) => new Set(list.split(" "));

const RULES: Record<Exclude<CodeLanguage, "json" | "text">, LanguageRules> = {
  shell: {
    // Single quotes do not honour backslash escapes in POSIX shells, which is
    // exactly why the generator uses them for the body.
    strings: [
      { delim: "'", escape: false, multiline: true },
      { delim: '"', escape: true, multiline: true },
    ],
    lineComments: ["#"],
    keywords: words("curl if then else fi for do done in export local echo set"),
    flags: true,
    embeddedJson: true,
  },
  javascript: {
    strings: [
      { delim: '"', escape: true, multiline: false },
      { delim: "'", escape: true, multiline: false },
      { delim: "`", escape: true, multiline: true },
    ],
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: words(
      "const let var function return await async if else for while new class import from export default try catch throw typeof of this null true false",
    ),
    flags: false,
    embeddedJson: false,
  },
  python: {
    strings: [
      { delim: '"""', escape: true, multiline: true },
      { delim: "'''", escape: true, multiline: true },
      { delim: '"', escape: true, multiline: false },
      { delim: "'", escape: true, multiline: false },
    ],
    lineComments: ["#"],
    keywords: words(
      "import from def return if elif else for while in with as try except raise class lambda None True False and or not print",
    ),
    flags: false,
    embeddedJson: false,
  },
  php: {
    strings: [
      { delim: '"', escape: true, multiline: false },
      { delim: "'", escape: true, multiline: false },
    ],
    lineComments: ["//", "#"],
    blockComment: ["/*", "*/"],
    keywords: words(
      "function return if else foreach as while new class use echo true false null array curl_init curl_setopt curl_exec curl_close",
    ),
    flags: false,
    embeddedJson: false,
  },
  go: {
    strings: [
      { delim: '"', escape: true, multiline: false },
      { delim: "`", escape: false, multiline: true },
    ],
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: words(
      "package import func return if else for range var const type struct defer nil true false make new string error",
    ),
    flags: false,
    embeddedJson: false,
  },
  java: {
    strings: [
      { delim: '"""', escape: true, multiline: true },
      { delim: '"', escape: true, multiline: false },
    ],
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: words(
      "package import public private static final class void new return if else for while try catch throw throws var int boolean String null true false",
    ),
    flags: false,
    embeddedJson: false,
  },
  csharp: {
    strings: [
      { delim: '"', escape: true, multiline: false },
      { delim: "@\"", escape: false, multiline: true },
    ],
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: words(
      "using namespace class public private static async await var new return if else foreach for while try catch throw string int bool null true false void",
    ),
    flags: false,
    embeddedJson: false,
  },
  dart: {
    strings: [
      { delim: '"', escape: true, multiline: false },
      { delim: "'", escape: true, multiline: false },
    ],
    lineComments: ["//"],
    blockComment: ["/*", "*/"],
    keywords: words(
      "import class void final const var async await return if else for while try catch throw new String int bool null true false print",
    ),
    flags: false,
    embeddedJson: false,
  },
};

/** The generators' own `language` field, mapped to what this module knows. */
export function toLanguage(token: string | undefined): CodeLanguage {
  switch ((token ?? "").toLowerCase()) {
    case "bash":
    case "sh":
    case "shell":
      return "shell";
    case "json":
      return "json";
    case "javascript":
    case "js":
    case "typescript":
      return "javascript";
    case "python":
      return "python";
    case "php":
      return "php";
    case "go":
      return "go";
    case "java":
      return "java";
    case "csharp":
    case "cs":
      return "csharp";
    case "dart":
      return "dart";
    default:
      return "text";
  }
}

const isWordChar = (c: string) => /[A-Za-z0-9_$]/.test(c);
const isDigit = (c: string) => c >= "0" && c <= "9";

// ---------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------

/**
 * JSON, line-local.
 *
 * Strings are matched whole, escapes included, so a quote inside a value can
 * never desynchronise the rest of the line. A string followed by a colon is a
 * key, which is the distinction worth colouring.
 */
const JSON_TOKEN =
  /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false)\b|\b(null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function tokenizeJson(line: string, offset = 0): Token[] {
  const tokens: Token[] = [];
  JSON_TOKEN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = JSON_TOKEN.exec(line)) !== null) {
    const [, str, colon, bool, nul, num] = match;
    const start = offset + match.index;

    if (str !== undefined) {
      tokens.push({ start, end: start + str.length, kind: colon ? "key" : "str" });
    } else if (bool !== undefined) {
      tokens.push({ start, end: start + bool.length, kind: "bool" });
    } else if (nul !== undefined) {
      tokens.push({ start, end: start + nul.length, kind: "null" });
    } else if (num !== undefined) {
      tokens.push({ start, end: start + num.length, kind: "num" });
    }
  }

  return tokens;
}

// ---------------------------------------------------------------------------
// Everything else
// ---------------------------------------------------------------------------

export interface TokenizedLine {
  tokens: Token[];
  next: LineState;
}

/**
 * Whether the inside of a quoted string is worth reading as JSON.
 *
 * Only the opening character is consulted, because a body written across
 * several lines opens with a bare `{` and nothing else. A string that turns
 * out not to be JSON simply yields no tokens and renders plain.
 */
const looksLikeJson = (body: string): boolean => {
  const trimmed = body.trimStart();
  return trimmed.startsWith("{") || trimmed.startsWith("[");
};

/**
 * Emits a string token, colouring its contents as JSON when they are JSON.
 *
 * This is the whole reason the preview is worth looking at for a cURL command:
 * the body is a JSON document inside a shell string, and painting it as one
 * flat green run is barely better than no highlighting at all.
 */
function pushString(
  tokens: Token[],
  line: string,
  start: number,
  end: number,
  delimLength: number,
  embeddedJson: boolean,
  closed: boolean,
): boolean {
  const innerStart = start + delimLength;
  const innerEnd = closed ? end - delimLength : end;
  const inner = line.slice(innerStart, innerEnd);

  if (!(embeddedJson && innerEnd > innerStart && looksLikeJson(inner))) {
    tokens.push({ start, end, kind: "str" });
    return false;
  }

  // The quotes stay string-coloured; what is between them becomes JSON.
  tokens.push({ start, end: innerStart, kind: "str" });
  tokens.push(...tokenizeJson(inner, innerStart));
  if (closed) tokens.push({ start: innerEnd, end, kind: "str" });
  return true;
}

export function tokenizeLine(
  line: string,
  language: CodeLanguage,
  state: LineState = INITIAL_STATE,
): TokenizedLine {
  if (language === "text") return { tokens: [], next: null };
  if (language === "json") return { tokens: tokenizeJson(line), next: null };

  const rules = RULES[language];
  const tokens: Token[] = [];
  let i = 0;

  // Finish whatever the previous line left open before reading anything new.
  if (state?.open === "comment" && rules.blockComment) {
    const close = line.indexOf(rules.blockComment[1]);
    if (close === -1) {
      return { tokens: [{ start: 0, end: line.length, kind: "comment" }], next: state };
    }
    const end = close + rules.blockComment[1].length;
    tokens.push({ start: 0, end, kind: "comment" });
    i = end;
  } else if (state?.open === "string") {
    const rule = rules.strings.find((s) => s.delim === state.delim);
    const close = rule ? findClose(line, 0, rule) : -1;

    if (close === -1) {
      // Still inside it. Whether this is a JSON document was decided on the
      // line that opened the string; this line cannot tell on its own.
      if (state.json) tokens.push(...tokenizeJson(line, 0));
      else if (line.length > 0) tokens.push({ start: 0, end: line.length, kind: "str" });
      return { tokens, next: state };
    }

    if (state.json) tokens.push(...tokenizeJson(line.slice(0, close), 0));
    else if (close > 0) tokens.push({ start: 0, end: close, kind: "str" });
    tokens.push({ start: close, end: close + state.delim.length, kind: "str" });
    i = close + state.delim.length;
  }

  let atArgumentStart = true;

  while (i < line.length) {
    const rest = line.slice(i);
    const char = line[i];

    if (/\s/.test(char)) {
      atArgumentStart = true;
      i += 1;
      continue;
    }

    // Comments
    const lineComment = rules.lineComments.find((marker) => rest.startsWith(marker));
    if (lineComment) {
      tokens.push({ start: i, end: line.length, kind: "comment" });
      return { tokens, next: null };
    }

    if (rules.blockComment && rest.startsWith(rules.blockComment[0])) {
      const close = line.indexOf(rules.blockComment[1], i + rules.blockComment[0].length);
      if (close === -1) {
        tokens.push({ start: i, end: line.length, kind: "comment" });
        return { tokens, next: { open: "comment" } };
      }
      const end = close + rules.blockComment[1].length;
      tokens.push({ start: i, end, kind: "comment" });
      i = end;
      continue;
    }

    // Strings. Longest delimiter first, so `"""` wins over `"`.
    const rule = [...rules.strings]
      .sort((a, b) => b.delim.length - a.delim.length)
      .find((s) => rest.startsWith(s.delim));

    if (rule) {
      const close = findClose(line, i + rule.delim.length, rule);
      if (close === -1) {
        const json = pushString(
          tokens,
          line,
          i,
          line.length,
          rule.delim.length,
          rules.embeddedJson,
          false,
        );
        return {
          tokens,
          next: rule.multiline ? { open: "string", delim: rule.delim, json } : null,
        };
      }
      const end = close + rule.delim.length;
      pushString(tokens, line, i, end, rule.delim.length, rules.embeddedJson, true);
      i = end;
      atArgumentStart = false;
      continue;
    }

    // Shell flags: `-X`, `--digest`, but not `-` on its own or a negative number.
    if (rules.flags && atArgumentStart && char === "-" && /^-{1,2}[A-Za-z]/.test(rest)) {
      let end = i;
      while (end < line.length && (line[end] === "-" || isWordChar(line[end]))) end += 1;
      tokens.push({ start: i, end, kind: "flag" });
      i = end;
      atArgumentStart = false;
      continue;
    }

    // Numbers
    if (isDigit(char)) {
      let end = i;
      while (end < line.length && /[0-9._]/.test(line[end])) end += 1;
      tokens.push({ start: i, end, kind: "num" });
      i = end;
      atArgumentStart = false;
      continue;
    }

    // Words
    if (isWordChar(char)) {
      let end = i;
      while (end < line.length && isWordChar(line[end])) end += 1;
      const word = line.slice(i, end);

      // Literals before keywords: several languages list `True` or `nil`
      // among their reserved words, and a literal is a literal wherever it
      // appears.
      if (word === "true" || word === "false" || word === "True" || word === "False") {
        tokens.push({ start: i, end, kind: "bool" });
      } else if (word === "null" || word === "None" || word === "nil") {
        tokens.push({ start: i, end, kind: "null" });
      } else if (rules.keywords.has(word)) {
        tokens.push({ start: i, end, kind: "kw" });
      }

      i = end;
      atArgumentStart = false;
      continue;
    }

    atArgumentStart = false;
    i += 1;
  }

  return { tokens, next: null };
}

/** The index of the closing delimiter, or -1 when the line ends first. */
function findClose(line: string, from: number, rule: StringRule): number {
  let i = from;
  while (i < line.length) {
    if (rule.escape && line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line.startsWith(rule.delim, i)) return i;
    i += 1;
  }
  return -1;
}

/**
 * The state each line begins in, in one pass over the document.
 *
 * Only walked for languages whose strings and comments actually span lines.
 * JSON cannot — an unescaped newline inside a string is not valid JSON — so a
 * large response never pays for this.
 */
export function lineStates(lines: string[], language: CodeLanguage): LineState[] {
  if (language === "json" || language === "text") return [];

  const states: LineState[] = new Array(lines.length);
  let state: LineState = INITIAL_STATE;

  for (let i = 0; i < lines.length; i += 1) {
    states[i] = state;
    state = tokenizeLine(lines[i], language, state).next;
  }

  return states;
}
