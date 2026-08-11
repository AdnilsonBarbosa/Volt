/**
 * Code-snippet importers.
 *
 * Each one recognises the shape of a client library's call and pulls the
 * request back out. They share the scanner in `parse.ts`, so quoting and
 * bracket matching are solved once.
 *
 * Partial success is the normal case: a snippet whose body is built at runtime
 * still yields a method, URL and headers, and says what it could not read.
 */
import type { AuthConfig, BodySpec, HttpMethod, KeyValue } from "../../types";
import { emptyAuth } from "../../types";
import { parseCurl } from "../curl";
import type { ImportWarning } from "../types";
import {
  asMethod,
  bodyFromRaw,
  extractAuth,
  matchBracket,
  nextString,
  objectLiteralToJson,
  readObjectPairs,
  readString,
  row,
  splitUrl,
} from "./parse";

export interface CodeLanguage {
  id: string;
  label: string;
  /** 0 to 1; below 0.5 the UI asks the user to confirm. */
  detect(source: string): number;
  parse(source: string): CodeParseResult;
}

export interface CodeParseResult {
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  auth: AuthConfig;
  warnings: ImportWarning[];
  /** What was recognised, for the preview. */
  parsed: string[];
}

const NO_BODY: BodySpec = { type: "none", raw: "", form: [] };

function finish(
  scope: string,
  method: HttpMethod,
  rawUrl: string,
  headers: KeyValue[],
  body: BodySpec,
  warnings: ImportWarning[],
): CodeParseResult {
  const { url, params } = splitUrl(rawUrl);
  const extracted = extractAuth(headers);

  const parsed = ["Method", "URL"];
  if (extracted.headers.length > 0) parsed.push(`Headers (${extracted.headers.length})`);
  if (params.length > 0) parsed.push(`Params (${params.length})`);
  if (body.type !== "none") parsed.push(`Body (${body.type})`);
  if (extracted.auth.type !== "none") parsed.push(`Auth (${extracted.auth.type})`);

  void scope;
  return {
    method,
    url,
    params,
    headers: extracted.headers,
    body,
    auth: extracted.auth,
    warnings,
    parsed,
  };
}

function contentTypeOf(headers: KeyValue[]): string {
  return headers.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "";
}

// ---------------------------------------------------------------------------
// JavaScript: fetch
// ---------------------------------------------------------------------------

export const fetchLanguage: CodeLanguage = {
  id: "fetch",
  label: "JavaScript Fetch",

  detect(source) {
    if (/\bfetch\s*\(/.test(source)) return /\baxios\b/.test(source) ? 0.5 : 0.9;
    return 0;
  },

  parse(source) {
    const warnings: ImportWarning[] = [];
    const call = source.search(/\bfetch\s*\(/);
    if (call === -1) throw new Error("no fetch call");

    const open = source.indexOf("(", call);
    const url = nextString(source, open + 1);
    if (!url) {
      throw new Error("the URL passed to fetch is not a literal");
    }

    let method: HttpMethod = "GET";
    let headers: KeyValue[] = [];
    let body: BodySpec = NO_BODY;

    // The options object, if there is one.
    const optionsStart = source.indexOf("{", url.end);
    const callEnd = matchBracket(source, open);
    if (optionsStart !== -1 && (callEnd === -1 || optionsStart < callEnd)) {
      const { pairs, dynamic } = readObjectPairs(source, optionsStart);

      for (const pair of pairs) {
        if (pair.key === "method") {
          method = asMethod(pair.value) ?? "GET";
        }
      }

      const headersKey = source.indexOf("headers", optionsStart);
      if (headersKey !== -1 && headersKey < (matchBracket(source, optionsStart) || Infinity)) {
        const headerObject = source.indexOf("{", headersKey);
        if (headerObject !== -1) {
          const read = readObjectPairs(source, headerObject);
          headers = read.pairs.map((p) => row(p.key, p.value));
          for (const name of read.dynamic) {
            warnings.push({
              scope: "Fetch",
              message: `Header "${name}" is built at runtime and was not imported.`,
            });
          }
        }
      }

      body = readJsBody(source, optionsStart, headers, warnings, "Fetch");

      if (dynamic.includes("body") && body.type === "none") {
        warnings.push({
          scope: "Fetch",
          message: "The request body is built at runtime and could not be imported.",
        });
      }
    }

    // A body without an explicit method means POST in practice.
    if (method === "GET" && body.type !== "none") method = "POST";

    return finish("Fetch", method, url.value, headers, body, warnings);
  },
};

/** Reads `body:` out of a fetch or axios options object. */
function readJsBody(
  source: string,
  objectStart: number,
  headers: KeyValue[],
  warnings: ImportWarning[],
  scope: string,
): BodySpec {
  const end = matchBracket(source, objectStart);
  const region = end === -1 ? source.slice(objectStart) : source.slice(objectStart, end);

  const key = /\b(body|data)\s*:/.exec(region);
  if (!key) return NO_BODY;

  const valueStart = objectStart + key.index + key[0].length;

  // JSON.stringify({...}) — the common case.
  const stringify = /^\s*JSON\.stringify\s*\(/.exec(source.slice(valueStart));
  if (stringify) {
    const parenIndex = valueStart + stringify[0].length - 1;
    const literalStart = source.indexOf("{", parenIndex);
    const arrayStart = source.indexOf("[", parenIndex);
    const start =
      literalStart !== -1 && (arrayStart === -1 || literalStart < arrayStart)
        ? literalStart
        : arrayStart;

    if (start !== -1) {
      const close = matchBracket(source, start);
      if (close !== -1) {
        const json = objectLiteralToJson(source.slice(start, close + 1));
        if (json) return { type: "json", raw: json, form: [] };
      }
    }
    warnings.push({
      scope,
      message: "The JSON body could not be read as literal data and was skipped.",
    });
    return NO_BODY;
  }

  // A plain string body.
  const literal = readString(source, skipSpace(source, valueStart));
  if (literal) {
    return bodyFromRaw(literal.value, contentTypeOf(headers));
  }

  // URLSearchParams({...}) or FormData.
  const urlEncoded = /^\s*new\s+URLSearchParams\s*\(/.exec(source.slice(valueStart));
  if (urlEncoded) {
    const objectIndex = source.indexOf("{", valueStart);
    if (objectIndex !== -1) {
      const { pairs } = readObjectPairs(source, objectIndex);
      return { type: "urlencoded", raw: "", form: pairs.map((p) => row(p.key, p.value)) };
    }
  }

  // An object literal used directly, which axios allows.
  const objectStartIndex = skipSpace(source, valueStart);
  if (source[objectStartIndex] === "{" || source[objectStartIndex] === "[") {
    const close = matchBracket(source, objectStartIndex);
    if (close !== -1) {
      const json = objectLiteralToJson(source.slice(objectStartIndex, close + 1));
      if (json) return { type: "json", raw: json, form: [] };
    }
  }

  return NO_BODY;
}

function skipSpace(text: string, index: number): number {
  let i = index;
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

// ---------------------------------------------------------------------------
// JavaScript: axios
// ---------------------------------------------------------------------------

export const axiosLanguage: CodeLanguage = {
  id: "axios",
  label: "Node.js Axios",

  detect(source) {
    if (/\baxios\s*[.(]/.test(source)) return 0.95;
    if (/require\(['"]axios['"]\)|from\s+['"]axios['"]/.test(source)) return 0.9;
    return 0;
  },

  parse(source) {
    const warnings: ImportWarning[] = [];

    // axios.get('url', ...) / axios.post('url', data, ...)
    const shorthand = /\baxios\.(get|post|put|patch|delete|head|options)\s*\(/i.exec(source);
    if (shorthand) {
      const method = asMethod(shorthand[1]) ?? "GET";
      const open = source.indexOf("(", shorthand.index);
      const url = nextString(source, open + 1);
      if (!url) throw new Error("the URL passed to axios is not a literal");

      let headers: KeyValue[] = [];
      const headersKey = source.indexOf("headers", url.end);
      if (headersKey !== -1) {
        const headerObject = source.indexOf("{", headersKey);
        if (headerObject !== -1) {
          const read = readObjectPairs(source, headerObject);
          headers = read.pairs.map((p) => row(p.key, p.value));
        }
      }

      // The second positional argument is the body for post/put/patch.
      let body: BodySpec = NO_BODY;
      if (["POST", "PUT", "PATCH"].includes(method)) {
        const afterUrl = skipSpace(source, url.end);
        if (source[afterUrl] === ",") {
          const dataStart = skipSpace(source, afterUrl + 1);
          if (source[dataStart] === "{" || source[dataStart] === "[") {
            const close = matchBracket(source, dataStart);
            if (close !== -1) {
              const json = objectLiteralToJson(source.slice(dataStart, close + 1));
              if (json) body = { type: "json", raw: json, form: [] };
              else
                warnings.push({
                  scope: "Axios",
                  message: "The request body is not literal data and was not imported.",
                });
            }
          } else {
            const literal = readString(source, dataStart);
            if (literal) body = bodyFromRaw(literal.value, contentTypeOf(headers));
          }
        }
      }

      return finish("Axios", method, url.value, headers, body, warnings);
    }

    // axios({ method, url, ... })
    const configCall = /\baxios\s*\(/.exec(source);
    if (!configCall) throw new Error("no axios call");

    const objectStart = source.indexOf("{", configCall.index);
    if (objectStart === -1) throw new Error("no axios configuration object");

    const { pairs, dynamic } = readObjectPairs(source, objectStart);
    const method = asMethod(pairs.find((p) => p.key === "method")?.value ?? "GET") ?? "GET";
    const url = pairs.find((p) => p.key === "url")?.value;
    if (url === undefined) throw new Error("the axios configuration has no literal url");

    let headers: KeyValue[] = [];
    const headersKey = source.indexOf("headers", objectStart);
    if (headersKey !== -1) {
      const headerObject = source.indexOf("{", headersKey);
      if (headerObject !== -1) {
        headers = readObjectPairs(source, headerObject).pairs.map((p) => row(p.key, p.value));
      }
    }

    let params: KeyValue[] = [];
    const paramsKey = /\bparams\s*:/.exec(source.slice(objectStart));
    if (paramsKey) {
      const paramsObject = source.indexOf("{", objectStart + paramsKey.index);
      if (paramsObject !== -1) {
        params = readObjectPairs(source, paramsObject).pairs.map((p) => row(p.key, p.value));
      }
    }

    const body = readJsBody(source, objectStart, headers, warnings, "Axios");
    if (dynamic.includes("data") && body.type === "none") {
      warnings.push({
        scope: "Axios",
        message: "The request body is built at runtime and could not be imported.",
      });
    }

    const result = finish("Axios", method, url, headers, body, warnings);
    // params from the config object join those found in the URL.
    result.params = [...result.params, ...params];
    if (params.length > 0 && !result.parsed.some((p) => p.startsWith("Params"))) {
      result.parsed.push(`Params (${params.length})`);
    }
    return result;
  },
};

// ---------------------------------------------------------------------------
// Python: requests
// ---------------------------------------------------------------------------

export const pythonLanguage: CodeLanguage = {
  id: "python-requests",
  label: "Python requests",

  detect(source) {
    if (/\brequests\.(get|post|put|patch|delete|head|options|request)\s*\(/i.test(source)) {
      return 0.95;
    }
    if (/^\s*import\s+requests\s*$/m.test(source)) return 0.7;
    return 0;
  },

  parse(source) {
    const warnings: ImportWarning[] = [];
    const call = /\brequests\.(get|post|put|patch|delete|head|options)\s*\(/i.exec(source);
    if (!call) throw new Error("no requests call");

    const method = asMethod(call[1]) ?? "GET";
    const open = source.indexOf("(", call.index);

    // The URL is either a literal or a variable assigned earlier.
    let url = "";
    const literal = nextString(source, open + 1);
    if (literal) {
      url = literal.value;
    } else {
      const variable = /^\s*([A-Za-z_]\w*)/.exec(source.slice(open + 1));
      if (variable) {
        const assignment = new RegExp(`^\\s*${variable[1]}\\s*=\\s*(['"])`, "m").exec(source);
        if (assignment) {
          const value = readString(source, assignment.index + assignment[0].length - 1);
          if (value) url = value.value;
        }
      }
    }
    if (url === "") throw new Error("the URL is not a literal");

    const headers = readPythonDict(source, "headers").map((p) => row(p.key, p.value));
    const params = readPythonDict(source, "params").map((p) => row(p.key, p.value));

    let body: BodySpec = NO_BODY;
    const callRegion = source.slice(open, matchBracket(source, open) + 1 || undefined);

    if (/\bjson\s*=/.test(callRegion)) {
      // Read with types intact, so numbers stay numbers.
      const object = readPythonObject(source, "payload");
      if (object && Object.keys(object).length > 0) {
        body = { type: "json", raw: JSON.stringify(object, null, 2), form: [] };
      } else {
        warnings.push({
          scope: "Python",
          message: "The JSON body could not be read as literal data.",
        });
      }
    } else if (/\bdata\s*=/.test(callRegion)) {
      const pairs = readPythonDict(source, "payload");
      if (pairs.length > 0) {
        body = { type: "urlencoded", raw: "", form: pairs.map((p) => row(p.key, p.value)) };
      } else {
        const assignment = /payload\s*=\s*(?:'''|"""|['"])/.exec(source);
        if (assignment) {
          const raw = readPythonString(source, assignment.index + assignment[0].length - 1);
          if (raw !== null) {
            body = bodyFromRaw(
              raw,
              headers.find((h) => h.key.toLowerCase() === "content-type")?.value ?? "",
            );
          }
        }
      }
    }

    const result = finish("Python", method, url, headers, body, warnings);
    result.params = [...result.params, ...params];
    if (params.length > 0 && !result.parsed.some((p) => p.startsWith("Params"))) {
      result.parsed.push(`Params (${params.length})`);
    }
    return result;
  },
};

/**
 * Reads a Python literal — string, number, bool, None, list or dict — and
 * returns it as the equivalent JavaScript value.
 *
 * Reading only strings would silently drop `"age": 3` from a JSON body, which
 * is exactly the kind of quiet loss an importer must not cause.
 */
function readPythonValue(
  source: string,
  start: number,
): { value: unknown; end: number } | null {
  let i = start;
  while (i < source.length && /\s/.test(source[i])) i += 1;

  const literal = readString(source, i);
  if (literal) return { value: literal.value, end: literal.end };

  if (source.startsWith("True", i)) return { value: true, end: i + 4 };
  if (source.startsWith("False", i)) return { value: false, end: i + 5 };
  if (source.startsWith("None", i)) return { value: null, end: i + 4 };

  const number = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(source.slice(i));
  if (number) return { value: Number(number[0]), end: i + number[0].length };

  if (source[i] === "{") {
    const close = matchBracket(source, i);
    if (close === -1) return null;
    return { value: readPythonPairs(source.slice(i + 1, close)), end: close + 1 };
  }

  if (source[i] === "[") {
    const close = matchBracket(source, i);
    if (close === -1) return null;

    const items: unknown[] = [];
    const inner = source.slice(i + 1, close);
    let cursor = 0;
    while (cursor < inner.length) {
      while (cursor < inner.length && /[\s,]/.test(inner[cursor])) cursor += 1;
      if (cursor >= inner.length) break;
      const item = readPythonValue(inner, cursor);
      if (!item) break;
      items.push(item.value);
      cursor = item.end;
    }
    return { value: items, end: close + 1 };
  }

  // `(None, 'value')` — a plain multipart field.
  if (source[i] === "(") {
    const close = matchBracket(source, i);
    if (close === -1) return null;
    const inside = source.slice(i + 1, close).trim();
    const last = /(['"])((?:[^'"\\]|\\.)*)\1\s*$/.exec(inside);
    return { value: last ? last[2] : "", end: close + 1 };
  }

  return null;
}

/** Reads the interior of a Python dict into an object. */
function readPythonPairs(inner: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  let i = 0;

  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i += 1;
    const key = readString(inner, i);
    if (!key) break;
    i = key.end;

    while (i < inner.length && /[\s:]/.test(inner[i])) i += 1;

    const value = readPythonValue(inner, i);
    if (!value) break;
    out[key.value] = value.value;
    i = value.end;
  }

  return out;
}

/** Reads `name = { ... }` as an object. */
function readPythonObject(source: string, name: string): Record<string, unknown> | null {
  const assignment = new RegExp(`(^|\\n)\\s*${name}\\s*=\\s*\\{`).exec(source);
  if (!assignment) return null;

  const start = source.indexOf("{", assignment.index);
  const close = matchBracket(source, start);
  if (close === -1) return null;

  return readPythonPairs(source.slice(start + 1, close));
}

/** The same, flattened to string pairs for headers and params. */
function readPythonDict(source: string, name: string): { key: string; value: string }[] {
  const object = readPythonObject(source, name);
  if (!object) return [];
  return Object.entries(object).map(([key, value]) => ({
    key,
    value: typeof value === "string" ? value : String(value),
  }));
}

/** Reads a Python string, including the triple-quoted form. */
function readPythonString(source: string, start: number): string | null {
  if (source.startsWith("'''", start) || source.startsWith('"""', start)) {
    const delimiter = source.slice(start, start + 3);
    const end = source.indexOf(delimiter, start + 3);
    if (end === -1) return null;
    return source.slice(start + 3, end);
  }
  return readString(source, start)?.value ?? null;
}

// ---------------------------------------------------------------------------
// cURL, reusing the importer from Phase 4
// ---------------------------------------------------------------------------

export const curlLanguage: CodeLanguage = {
  id: "curl",
  label: "cURL",

  detect(source) {
    return /^\s*curl[\s\n]/i.test(source) ? 0.98 : 0;
  },

  parse(source) {
    const { request, warnings } = parseCurl(source);
    return {
      method: request.method,
      url: request.url,
      params: request.params,
      headers: request.headers,
      body: request.body,
      auth: request.auth,
      warnings,
      parsed: [
        "Method",
        "URL",
        ...(request.headers.length > 0 ? [`Headers (${request.headers.length})`] : []),
        ...(request.params.length > 0 ? [`Params (${request.params.length})`] : []),
        ...(request.body.type !== "none" ? [`Body (${request.body.type})`] : []),
        ...(request.auth.type !== "none" ? [`Auth (${request.auth.type})`] : []),
      ],
    };
  },
};

// ---------------------------------------------------------------------------
// Java, C#, PHP, Dart
// ---------------------------------------------------------------------------

/**
 * Reads a request out of a statement-based client.
 *
 * These languages all express the same shape — a URI, a series of header
 * calls, a body string — so one configurable reader handles them, driven by the
 * patterns each library uses.
 */
function statementLanguage(config: {
  id: string;
  label: string;
  signals: RegExp[];
  urlPatterns: RegExp[];
  methodPatterns: RegExp[];
  headerPatterns: RegExp[];
  bodyPatterns: RegExp[];
  scope: string;
}): CodeLanguage {
  return {
    id: config.id,
    label: config.label,

    detect(source) {
      const hits = config.signals.filter((pattern) => pattern.test(source)).length;
      if (hits === 0) return 0;
      return Math.min(0.95, 0.55 + hits * 0.2);
    },

    parse(source) {
      const warnings: ImportWarning[] = [];

      let url = "";
      for (const pattern of config.urlPatterns) {
        const match = pattern.exec(source);
        if (match?.[1]) {
          url = match[1];
          break;
        }
      }
      if (url === "") throw new Error("no literal URL found");

      let method: HttpMethod = "GET";
      for (const pattern of config.methodPatterns) {
        const match = pattern.exec(source);
        const found = match?.[1] ? asMethod(match[1]) : null;
        if (found) {
          method = found;
          break;
        }
      }

      const headers: KeyValue[] = [];
      for (const pattern of config.headerPatterns) {
        const global = new RegExp(pattern.source, "g" + pattern.flags.replace("g", ""));
        for (const match of source.matchAll(global)) {
          if (match[1] && match[2] !== undefined) headers.push(row(match[1], match[2]));
        }
      }

      let body: BodySpec = NO_BODY;
      for (const pattern of config.bodyPatterns) {
        const match = pattern.exec(source);
        if (match?.[1] !== undefined) {
          body = bodyFromRaw(match[1], contentTypeOf(headers));
          break;
        }
      }

      if (body.type === "none" && /\bbody\b|\bcontent\b/i.test(source) && method !== "GET") {
        warnings.push({
          scope: config.scope,
          message: "A request body was referenced but could not be read as a literal.",
        });
      }

      return finish(config.scope, method, url, headers, body, warnings);
    },
  };
}

export const javaLanguage = statementLanguage({
  id: "java-httpclient",
  label: "Java HttpClient",
  scope: "Java",
  signals: [/HttpRequest\.newBuilder\s*\(/, /java\.net\.http/, /HttpClient\.new/],
  urlPatterns: [/URI\.create\s*\(\s*"((?:[^"\\]|\\.)*)"/],
  methodPatterns: [
    /\.method\s*\(\s*"([A-Za-z]+)"/,
    /\.(GET|POST|PUT|DELETE)\s*\(/,
  ],
  headerPatterns: [/\.header\s*\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/],
  bodyPatterns: [
    /String\s+body\s*=\s*"""\n([\s\S]*?)\n\s*"""/,
    /String\s+body\s*=\s*"((?:[^"\\]|\\.)*)"/,
    /BodyPublishers\.ofString\s*\(\s*"((?:[^"\\]|\\.)*)"/,
  ],
});

export const csharpLanguage = statementLanguage({
  id: "csharp-httpclient",
  label: "C# HttpClient",
  scope: "C#",
  signals: [/new\s+HttpRequestMessage\s*\(/, /new\s+HttpClient\s*\(/, /System\.Net\.Http/],
  urlPatterns: [
    /new\s+HttpRequestMessage\s*\([^,]*,\s*"((?:[^"\\]|\\.)*)"/,
    /client\.(?:GetAsync|PostAsync|PutAsync|DeleteAsync)\s*\(\s*"((?:[^"\\]|\\.)*)"/,
  ],
  methodPatterns: [
    /new\s+HttpMethod\s*\(\s*"([A-Za-z]+)"/,
    /HttpMethod\.(Get|Post|Put|Delete|Head|Options|Patch)\b/,
  ],
  headerPatterns: [
    /Headers\.(?:TryAddWithoutValidation|Add)\s*\(\s*"((?:[^"\\]|\\.)*)"\s*,\s*"((?:[^"\\]|\\.)*)"\s*\)/,
  ],
  bodyPatterns: [
    /var\s+body\s*=\s*@"((?:[^"]|"")*)"/,
    /var\s+body\s*=\s*"((?:[^"\\]|\\.)*)"/,
    /new\s+StringContent\s*\(\s*"((?:[^"\\]|\\.)*)"/,
  ],
});

export const phpLanguage = statementLanguage({
  id: "php-curl",
  label: "PHP cURL",
  scope: "PHP",
  signals: [/curl_init\s*\(/, /curl_setopt(?:_array)?\s*\(/],
  urlPatterns: [
    /CURLOPT_URL\s*=>\s*'((?:[^'\\]|\\.)*)'/,
    /CURLOPT_URL\s*,\s*'((?:[^'\\]|\\.)*)'/,
  ],
  methodPatterns: [
    /CURLOPT_CUSTOMREQUEST\s*=>\s*'([A-Za-z]+)'/,
    /CURLOPT_CUSTOMREQUEST\s*,\s*'([A-Za-z]+)'/,
  ],
  headerPatterns: [/'((?:[A-Za-z-]+))\s*:\s*((?:[^'\\]|\\.)*)'/],
  bodyPatterns: [
    /\$body\s*=\s*<<<'JSON'\n([\s\S]*?)\nJSON/,
    /\$body\s*=\s*'((?:[^'\\]|\\.)*)'/,
    /CURLOPT_POSTFIELDS\s*=>\s*'((?:[^'\\]|\\.)*)'/,
  ],
});

export const dartLanguage = statementLanguage({
  id: "dart-http",
  label: "Dart http",
  scope: "Dart",
  signals: [/package:http\/http\.dart/, /Uri\.parse\s*\(/, /package:dio\/dio\.dart/],
  urlPatterns: [/Uri\.parse\s*\(\s*'((?:[^'\\]|\\.)*)'/, /dio\.request\s*\(\s*'((?:[^'\\]|\\.)*)'/],
  methodPatterns: [
    /http\.(get|post|put|patch|delete|head)\s*\(/,
    /method\s*:\s*'([A-Za-z]+)'/,
    /MultipartRequest\s*\(\s*'([A-Za-z]+)'/,
  ],
  headerPatterns: [
    /headers\[\s*'((?:[^'\\]|\\.)*)'\s*\]\s*=\s*'((?:[^'\\]|\\.)*)'/,
    /'((?:[A-Za-z-]+))'\s*:\s*'((?:[^'\\]|\\.)*)'/,
  ],
  bodyPatterns: [
    /final\s+body\s*=\s*r?'''\n?([\s\S]*?)'''/,
    /final\s+body\s*=\s*r?'((?:[^'\\]|\\.)*)'/,
  ],
});

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

export const CODE_LANGUAGES: CodeLanguage[] = [
  curlLanguage,
  fetchLanguage,
  axiosLanguage,
  pythonLanguage,
  javaLanguage,
  csharpLanguage,
  phpLanguage,
  dartLanguage,
];

export interface CodeDetection {
  language: CodeLanguage | null;
  confidence: number;
  uncertain: boolean;
}

export function detectCodeLanguage(source: string): CodeDetection {
  let best: CodeLanguage | null = null;
  let bestScore = 0;

  for (const language of CODE_LANGUAGES) {
    let score = 0;
    try {
      score = language.detect(source);
    } catch {
      score = 0;
    }
    if (score > bestScore) {
      best = language;
      bestScore = score;
    }
  }

  return { language: best, confidence: bestScore, uncertain: bestScore < 0.5 };
}

export function languageById(id: string): CodeLanguage | null {
  return CODE_LANGUAGES.find((language) => language.id === id) ?? null;
}

export { emptyAuth };
