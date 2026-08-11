/**
 * String escaping, per target language.
 *
 * Every generator goes through these rather than concatenating quotes by hand.
 * A value like `He said "hi"\n` or `C:\path` has to survive intact into eight
 * different syntaxes, and getting it wrong produces code that looks right and
 * does not compile.
 */

/**
 * A double-quoted string for the C family: Java, C#, Go, Dart, JavaScript.
 *
 * Non-printable characters become escapes; everything else is passed through,
 * so unicode stays readable rather than turning into `\u00e3`.
 */
export function quoteDouble(value: string): string {
  let out = '"';
  for (const char of value) {
    switch (char) {
      case '"':
        out += '\\"';
        break;
      case "\\":
        out += "\\\\";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default:
        // Other control characters have no readable form.
        out += char < " " ? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}` : char;
    }
  }
  return `${out}"`;
}

/** A single-quoted string for JavaScript, Python, PHP and Dart. */
export function quoteSingle(value: string): string {
  let out = "'";
  for (const char of value) {
    switch (char) {
      case "'":
        out += "\\'";
        break;
      case "\\":
        out += "\\\\";
        break;
      case "\n":
        out += "\\n";
        break;
      case "\r":
        out += "\\r";
        break;
      case "\t":
        out += "\\t";
        break;
      default:
        out += char < " " ? `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}` : char;
    }
  }
  return `${out}'`;
}

/**
 * A single-quoted POSIX shell word.
 *
 * Inside single quotes the shell treats everything literally, so the only
 * character needing care is the quote itself, closed and reopened around an
 * escaped one.
 */
export function quoteShell(value: string): string {
  if (value === "") return "''";
  // Unquoted is fine and more readable when nothing needs protecting.
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(value)) return value;
  return `'${value.split("'").join(`'\\''`)}'`;
}

/**
 * A PowerShell single-quoted string, where the quote is doubled rather than
 * backslash-escaped.
 */
export function quotePowerShell(value: string): string {
  return `'${value.split("'").join("''")}'`;
}

/**
 * A Python string.
 *
 * Multi-line values use a triple-quoted literal, which keeps a JSON body
 * readable instead of collapsing it into one line of `\n` escapes.
 */
export function pythonString(value: string): string {
  if (!value.includes("\n")) return quoteSingle(value);
  // A triple-quoted string cannot end in a quote or contain the delimiter.
  if (!value.includes('"""') && !value.endsWith('"')) {
    return `"""${value}"""`;
  }
  return quoteSingle(value);
}

/**
 * A Java text block for multi-line content, falling back to a quoted string.
 *
 * Text blocks are Java 15+, which is a safe assumption for the HttpClient API
 * this targets (Java 11+), and vastly more readable for a JSON body.
 */
export function javaBody(value: string, indent: string): string {
  if (!value.includes("\n")) return quoteDouble(value);

  const escaped = value.split("\\").join("\\\\").split('"""').join('\\"\\"\\"');
  const body = escaped
    .split("\n")
    .map((line) => indent + line)
    .join("\n");
  return `"""\n${body}\n${indent}"""`;
}

/** A C# verbatim string for multi-line content, where `"` is doubled. */
export function csharpBody(value: string): string {
  if (!value.includes("\n")) return quoteDouble(value);
  return `@"${value.split('"').join('""')}"`;
}

/** A Go raw string literal, which cannot contain a backquote. */
export function goBody(value: string): string {
  if (!value.includes("\n")) return quoteDouble(value);
  if (!value.includes("`")) return `\`${value}\``;
  return quoteDouble(value);
}

/** A PHP heredoc for multi-line content. */
export function phpBody(value: string): string {
  if (!value.includes("\n")) return quoteSingle(value);
  if (!value.includes("\nJSON")) {
    // Nowdoc: single-quoted, so `$` inside a JSON body is not interpolated.
    return `<<<'JSON'\n${value}\nJSON`;
  }
  return quoteSingle(value);
}

/**
 * A Dart string.
 *
 * Dart interpolates `$`, so a body containing one needs a raw string.
 */
export function dartString(value: string): string {
  if (value.includes("\n")) {
    if (!value.includes("'''")) {
      return value.includes("$") ? `r'''${value}'''` : `'''${value}'''`;
    }
  }
  if (value.includes("$")) {
    return `r${quoteSingle(value.split("\\").join("\\\\"))}`;
  }
  return quoteSingle(value);
}

/** Percent-encodes a query parameter the way a browser would. */
export function encodeParam(value: string): string {
  return encodeURIComponent(value);
}

/** Builds a query string from pairs, or an empty string when there are none. */
export function buildQuery(params: { name: string; value: string }[]): string {
  if (params.length === 0) return "";
  return params
    .map((p) => `${encodeParam(p.name)}=${encodeParam(p.value)}`)
    .join("&");
}
