/**
 * cURL importer.
 *
 * The command is tokenised the way a POSIX shell would, then the tokens are
 * walked as flags. A single regex over the whole command breaks on quoted
 * strings containing spaces, `-H` inside a JSON body, or line continuations —
 * all of which appear in real commands copied from browser devtools.
 *
 * Nothing is executed. The text is only ever read.
 */
import { nanoid } from "nanoid";
import type { AuthConfig, BodySpec, HttpMethod, KeyValue } from "../types";
import { emptyAuth, HTTP_METHODS } from "../types";
import {
  emptyResult,
  ImportError,
  type DetectInput,
  type ImportResult,
  type ImportWarning,
  type Importer,
  type ImportedRequest,
} from "./types";

const row = (key: string, value: string): KeyValue => ({
  id: nanoid(8),
  key,
  value,
  enabled: true,
});

/**
 * Splits a command into tokens, honouring single quotes, double quotes,
 * backslash escapes and line continuations.
 */
export function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  let i = 0;

  const push = () => {
    if (started) tokens.push(current);
    current = "";
    started = false;
  };

  while (i < command.length) {
    const char = command[i];

    if (quote === "'") {
      // Single quotes are literal in POSIX: no escapes at all.
      if (char === "'") quote = null;
      else current += char;
      i += 1;
      continue;
    }

    if (quote === '"') {
      if (char === "\\" && i + 1 < command.length) {
        const next = command[i + 1];
        // Inside double quotes a backslash only escapes a few characters;
        // everything else keeps the backslash, which matters for JSON bodies.
        current += '"\\$`\n'.includes(next) ? next : char + next;
        i += 2;
        continue;
      }
      if (char === '"') quote = null;
      else current += char;
      i += 1;
      continue;
    }

    if (char === "\\") {
      const next = command[i + 1];
      // A backslash before a newline is a line continuation.
      if (next === "\n" || (next === "\r" && command[i + 2] === "\n")) {
        i += next === "\r" ? 3 : 2;
        continue;
      }
      if (next !== undefined) {
        current += next;
        started = true;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    // Windows-style continuation, as pasted from PowerShell or CMD.
    if (char === "^" && (command[i + 1] === "\n" || command[i + 1] === "\r")) {
      i += 1;
      continue;
    }

    if (char === '"' || char === "'") {
      quote = char;
      started = true;
      i += 1;
      continue;
    }

    if (/\s/.test(char)) {
      push();
      i += 1;
      continue;
    }

    current += char;
    started = true;
    i += 1;
  }

  if (quote) {
    throw new ImportError(
      "The command has an unclosed quote.",
      "Check that every quote in the cURL command is closed.",
    );
  }

  push();
  return tokens;
}

/** Flags that take a value we care about. */
const VALUE_FLAGS = new Set([
  "-X",
  "--request",
  "-H",
  "--header",
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-ascii",
  "--data-urlencode",
  "-F",
  "--form",
  "-u",
  "--user",
  "-A",
  "--user-agent",
  "-b",
  "--cookie",
  "-e",
  "--referer",
  "--url",
  "--proxy",
  "-x",
  "--connect-timeout",
  "-m",
  "--max-time",
  "-o",
  "--output",
  "--cert",
  "--key",
]);

/** Flags that are understood but carry no request data. */
const IGNORED_FLAGS = new Set([
  "-s",
  "--silent",
  "-v",
  "--verbose",
  "-k",
  "--insecure",
  "-L",
  "--location",
  "-i",
  "--include",
  "-f",
  "--fail",
  "-g",
  "--globoff",
  "--compressed",
  "-#",
  "--progress-bar",
  "-S",
  "--show-error",
  "-N",
  "--no-buffer",
]);

/**
 * Splits bundled short flags: `-sSL` becomes `-s -S -L`.
 *
 * curl accepts bundling, and commands copied from documentation lean on it
 * heavily. A flag that takes a value ends the bundle and keeps the rest of the
 * token as its value, exactly as curl does with `-XPOST`.
 */
function expandShortFlags(tokens: string[]): string[] {
  const out: string[] = [];

  for (const token of tokens) {
    const isBundle =
      token.length > 2 && token.startsWith("-") && !token.startsWith("--") && !VALUE_FLAGS.has(token);

    if (!isBundle) {
      out.push(token);
      continue;
    }

    let consumed = false;
    for (let i = 1; i < token.length; i += 1) {
      const flag = `-${token[i]}`;
      if (VALUE_FLAGS.has(flag)) {
        out.push(flag);
        // The remainder of the token is the value, if there is any.
        const rest = token.slice(i + 1);
        if (rest !== "") out.push(rest);
        consumed = true;
        break;
      }
      out.push(flag);
    }
    if (!consumed) continue;
  }

  return out;
}

interface Parsed {
  request: ImportedRequest;
  warnings: ImportWarning[];
}

function splitHeader(text: string): [string, string] | null {
  const index = text.indexOf(":");
  if (index <= 0) return null;
  return [text.slice(0, index).trim(), text.slice(index + 1).trim()];
}

function nameFromUrl(url: string, method: string): string {
  try {
    const parsed = new URL(url.replace(/\{\{[^}]+\}\}/g, "placeholder"));
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    return last ? `${method} ${last}` : `${method} ${parsed.hostname}`;
  } catch {
    return `${method} request`;
  }
}

/** Parses one cURL command into a request. */
export function parseCurl(command: string): Parsed {
  const tokens = expandShortFlags(tokenize(command.trim()));
  if (tokens.length === 0) throw new ImportError("The command is empty.");

  const start = tokens.findIndex((t) => t === "curl" || t.endsWith("/curl") || t.endsWith("curl.exe"));
  if (start === -1) {
    throw new ImportError(
      "This does not look like a cURL command.",
      "The command should begin with `curl`.",
    );
  }

  const warnings: ImportWarning[] = [];
  const headers: KeyValue[] = [];
  const formRows: KeyValue[] = [];
  const dataParts: string[] = [];
  let urlencodedParts: string[] = [];

  let url = "";
  let method: HttpMethod | null = null;
  let auth = emptyAuth();
  let isMultipart = false;

  for (let i = start + 1; i < tokens.length; i += 1) {
    const token = tokens[i];

    // A bare argument is the URL.
    if (!token.startsWith("-")) {
      if (url === "") url = token;
      continue;
    }

    if (IGNORED_FLAGS.has(token)) continue;

    // `--header=value` and `-H=value` forms.
    let flag = token;
    let inlineValue: string | null = null;
    const equals = token.indexOf("=");
    if (token.startsWith("--") && equals > 0) {
      flag = token.slice(0, equals);
      inlineValue = token.slice(equals + 1);
    }

    const takesValue = VALUE_FLAGS.has(flag);
    const value = inlineValue ?? (takesValue ? tokens[++i] : undefined);

    if (takesValue && value === undefined) {
      warnings.push({ scope: "cURL", message: `${flag} was given without a value.` });
      continue;
    }

    switch (flag) {
      case "-X":
      case "--request": {
        const upper = (value ?? "").toUpperCase();
        if ((HTTP_METHODS as readonly string[]).includes(upper)) {
          method = upper as HttpMethod;
        } else {
          warnings.push({ scope: "cURL", message: `Unsupported method ${upper}; using GET.` });
        }
        break;
      }

      case "--url":
        url = value ?? "";
        break;

      case "-H":
      case "--header": {
        const pair = splitHeader(value ?? "");
        if (!pair) {
          warnings.push({ scope: "cURL", message: `Could not read header "${value}".` });
          break;
        }
        const [name, headerValue] = pair;
        // Authorization becomes a configured auth type where it maps cleanly.
        if (name.toLowerCase() === "authorization") {
          const bearer = /^Bearer\s+(.+)$/i.exec(headerValue);
          const basic = /^Basic\s+(.+)$/i.exec(headerValue);
          if (bearer) {
            auth = { ...emptyAuth(), type: "bearer", token: bearer[1].trim() };
            break;
          }
          if (basic) {
            const decoded = decodeBase64(basic[1].trim());
            if (decoded && decoded.includes(":")) {
              const separator = decoded.indexOf(":");
              auth = {
                ...emptyAuth(),
                type: "basic",
                username: decoded.slice(0, separator),
                password: decoded.slice(separator + 1),
              };
              break;
            }
          }
        }
        headers.push(row(name, headerValue));
        break;
      }

      case "-d":
      case "--data":
      case "--data-raw":
      case "--data-binary":
      case "--data-ascii":
        dataParts.push(value ?? "");
        break;

      case "--data-urlencode":
        urlencodedParts.push(value ?? "");
        break;

      case "-F":
      case "--form": {
        isMultipart = true;
        const text = value ?? "";
        const separator = text.indexOf("=");
        if (separator <= 0) {
          warnings.push({ scope: "cURL", message: `Could not read form field "${text}".` });
          break;
        }
        const fieldValue = text.slice(separator + 1);
        const fieldName = text.slice(0, separator);

        // `@path` attaches a file; `<path` sends its contents as the value.
        // Only the first has a home in the editor, and the path is kept as
        // written — it is a path on the machine that will send the request.
        if (fieldValue.startsWith("@")) {
          // cURL allows `;type=` and `;filename=` after the path.
          const path = fieldValue.slice(1).split(";")[0];
          formRows.push({ ...row(fieldName, path), kind: "file" });
          break;
        }

        if (fieldValue.startsWith("<")) {
          warnings.push({
            scope: "cURL",
            message: `"${fieldName}" reads its value from ${fieldValue.slice(1)}. Fogo attaches files but does not inline their contents, so the field was imported empty.`,
          });
          formRows.push(row(fieldName, ""));
          break;
        }

        formRows.push(row(fieldName, fieldValue));
        break;
      }

      case "-u":
      case "--user": {
        const text = value ?? "";
        const separator = text.indexOf(":");
        auth = {
          ...emptyAuth(),
          type: "basic",
          username: separator >= 0 ? text.slice(0, separator) : text,
          password: separator >= 0 ? text.slice(separator + 1) : "",
        };
        break;
      }

      case "-A":
      case "--user-agent":
        headers.push(row("User-Agent", value ?? ""));
        break;

      case "-b":
      case "--cookie":
        headers.push(row("Cookie", value ?? ""));
        break;

      case "-e":
      case "--referer":
        headers.push(row("Referer", value ?? ""));
        break;

      case "-x":
      case "--proxy":
        warnings.push({ scope: "cURL", message: "Proxy settings were not imported." });
        break;

      case "--cert":
      case "--key":
        warnings.push({ scope: "cURL", message: "Client certificates were not imported." });
        break;

      case "-o":
      case "--output":
      case "-m":
      case "--max-time":
      case "--connect-timeout":
        // Understood, nothing to carry into the request.
        break;

      default:
        if (!takesValue) {
          warnings.push({ scope: "cURL", message: `Ignored unknown flag ${flag}.` });
        }
    }
  }

  if (url === "") {
    throw new ImportError(
      "No URL was found in the command.",
      "A cURL command needs a URL, for example: curl https://api.example.com/users",
    );
  }

  // Query parameters live in the URL; split them out so the table shows them.
  const { cleanUrl, params } = extractParams(url);

  const body = buildBody(dataParts, urlencodedParts, formRows, isMultipart, headers);

  // A body implies POST unless the command said otherwise.
  const resolvedMethod: HttpMethod =
    method ?? (body.type !== "none" ? "POST" : "GET");

  return {
    request: {
      name: nameFromUrl(cleanUrl, resolvedMethod),
      method: resolvedMethod,
      url: cleanUrl,
      params,
      headers,
      body,
      auth,
    },
    warnings,
  };
}

function decodeBase64(value: string): string | null {
  try {
    return typeof atob === "function" ? atob(value) : null;
  } catch {
    return null;
  }
}

function extractParams(url: string): { cleanUrl: string; params: KeyValue[] } {
  const index = url.indexOf("?");
  if (index === -1) return { cleanUrl: url, params: [] };

  const query = url.slice(index + 1);
  const base = url.slice(0, index);
  const params: KeyValue[] = [];

  for (const pair of query.split("&")) {
    if (pair === "") continue;
    const separator = pair.indexOf("=");
    const key = separator >= 0 ? pair.slice(0, separator) : pair;
    const value = separator >= 0 ? pair.slice(separator + 1) : "";
    params.push(row(safeDecode(key), safeDecode(value)));
  }

  return { cleanUrl: base, params };
}

/** Percent-decoding that leaves malformed sequences alone rather than throwing. */
function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text.replace(/\+/g, " "));
  } catch {
    return text;
  }
}

function buildBody(
  dataParts: string[],
  urlencodedParts: string[],
  formRows: KeyValue[],
  isMultipart: boolean,
  headers: KeyValue[],
): BodySpec {
  const empty: BodySpec = { type: "none", raw: "", form: [] };

  if (isMultipart) {
    return { type: "form", raw: "", form: formRows };
  }

  if (urlencodedParts.length > 0) {
    const rows = urlencodedParts.map((part) => {
      const separator = part.indexOf("=");
      return separator >= 0
        ? row(part.slice(0, separator), safeDecode(part.slice(separator + 1)))
        : row(part, "");
    });
    return { type: "urlencoded", raw: "", form: rows };
  }

  if (dataParts.length === 0) return empty;

  // Repeated -d flags are joined with & exactly as curl does.
  const raw = dataParts.join("&");
  const contentType =
    headers.find((h) => h.key.toLowerCase() === "content-type")?.value.toLowerCase() ?? "";

  if (contentType.includes("x-www-form-urlencoded")) {
    const rows = raw
      .split("&")
      .filter(Boolean)
      .map((pair) => {
        const separator = pair.indexOf("=");
        return separator >= 0
          ? row(safeDecode(pair.slice(0, separator)), safeDecode(pair.slice(separator + 1)))
          : row(safeDecode(pair), "");
      });
    return { type: "urlencoded", raw: "", form: rows };
  }

  if (contentType.includes("json") || looksLikeJson(raw)) {
    return { type: "json", raw, form: [] };
  }

  return { type: "text", raw, form: [] };
}

function looksLikeJson(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return false;
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    // A body with {{variables}} in it is not valid JSON but is still JSON-shaped.
    return /\{\{[^}]+\}\}/.test(trimmed);
  }
}

export const curlImporter: Importer = {
  format: "curl",

  detect(input: DetectInput): number {
    const text = input.text.trim();
    if (/^curl[\s\n]/i.test(text)) return 0.95;
    if (/(^|\n)\s*curl\s+["'-]/i.test(text)) return 0.8;
    return 0;
  },

  parse(input: DetectInput): ImportResult {
    const { request, warnings } = parseCurl(input.text);
    const result = emptyResult("curl");
    result.collections = [
      {
        name: "Imported",
        description: "",
        folders: [],
        requests: [request],
      },
    ];
    result.warnings = warnings;
    return result;
  },
};

export type { AuthConfig };
