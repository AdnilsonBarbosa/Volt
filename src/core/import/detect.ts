/**
 * Format detection and the entry point every import goes through.
 *
 * The user should not have to know which importer they need. Content is parsed
 * once (JSON, then YAML), offered to every importer, and the most confident one
 * wins. The file extension is a tie-breaker, never the decision — files get
 * renamed, and a `.txt` full of JSON is still a Postman collection.
 */
import { parse as parseYaml } from "yaml";
import { codeImporter } from "./code/importer";
import { curlImporter } from "./curl";
import { folderFileKind, folderFileMessage } from "./folder";
import { openApiImporter } from "./openapi";
import { postmanCollectionImporter, postmanEnvironmentImporter } from "./postman";
import { fogoImporter } from "./fogo";
import {
  FORMAT_LABELS,
  ImportError,
  type DetectInput,
  type ImportFormat,
  type ImportResult,
  type Importer,
} from "./types";

/** Every importer, in no particular order — confidence decides. */
const IMPORTERS: Importer[] = [
  curlImporter,
  codeImporter,
  fogoImporter,
  postmanCollectionImporter,
  postmanEnvironmentImporter,
  openApiImporter,
];

/** Anything larger is almost certainly not a hand-written API description. */
const MAX_INPUT_BYTES = 25 * 1024 * 1024;

export interface Detection {
  format: ImportFormat;
  label: string;
  confidence: number;
  /** True when the caller should ask the user to confirm the format. */
  uncertain: boolean;
}

/**
 * Parses the text once so importers do not each re-parse it.
 *
 * YAML is attempted only when JSON fails, and only when the text does not look
 * like a shell command — `curl -H "a: b"` is regrettably valid YAML.
 */
export function prepareInput(text: string, fileName?: string): DetectInput {
  const trimmed = text.trim();
  let json: unknown;

  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      json = JSON.parse(trimmed);
    } catch (error) {
      // A file that opens like JSON but does not parse is worth reporting
      // precisely, rather than being silently retried as YAML.
      throw new ImportError(
        "The file starts like JSON but could not be parsed.",
        error instanceof Error ? error.message : undefined,
      );
    }
  } else if (trimmed !== "" && !looksLikeCode(trimmed)) {
    try {
      const parsed: unknown = parseYaml(trimmed, { maxAliasCount: 100 });
      // A YAML scalar is just text; only structures are useful here.
      if (typeof parsed === "object" && parsed !== null) json = parsed;
    } catch {
      // Not YAML either. The text importers still get their chance.
    }
  }

  return { text, fileName, json };
}

/**
 * Source code that YAML would happily misparse.
 *
 * `curl -H "a: b"` and `headers: { "X": "y" }` are both valid YAML, and a YAML
 * parse succeeding would make the code importers look inapplicable.
 */
function looksLikeCode(text: string): boolean {
  return (
    /^\s*curl[\s\n]/i.test(text) ||
    /\b(fetch|axios|requests)\s*[.(]/.test(text) ||
    /\b(import|using|package|const|final|var|public\s+class)\b/.test(text) ||
    /curl_init\s*\(/.test(text)
  );
}

export function detectFormat(input: DetectInput): Detection {
  let best: Importer | null = null;
  let bestScore = 0;

  for (const importer of IMPORTERS) {
    let score = 0;
    try {
      score = importer.detect(input);
    } catch {
      // A detector must never take the import down with it.
      score = 0;
    }
    if (score > bestScore) {
      best = importer;
      bestScore = score;
    }
  }

  if (!best || bestScore === 0) {
    return { format: "unknown", label: FORMAT_LABELS.unknown, confidence: 0, uncertain: true };
  }

  return {
    format: best.format,
    label: FORMAT_LABELS[best.format],
    confidence: bestScore,
    uncertain: bestScore < 0.7,
  };
}

export function importerFor(format: ImportFormat): Importer | null {
  return IMPORTERS.find((importer) => importer.format === format) ?? null;
}

/**
 * Detects and parses in one step.
 *
 * `forceFormat` lets the user override a low-confidence guess.
 */
export function parseImport(
  text: string,
  options: { fileName?: string; forceFormat?: ImportFormat } = {},
): ImportResult {
  if (text.trim() === "") {
    throw new ImportError("There is nothing to import.", "Paste some content or choose a file.");
  }

  // Measured in UTF-16 code units, which is close enough for a sanity limit.
  if (text.length > MAX_INPUT_BYTES) {
    throw new ImportError(
      "That file is too large to import.",
      `The limit is ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} MB.`,
    );
  }

  const input = prepareInput(text, options.fileName);

  const format = options.forceFormat ?? detectFormat(input).format;
  if (format === "unknown") {
    // Consulted only once every importer has declined, so a file that would
    // have imported can never be intercepted here.
    const kind = folderFileKind(input.json);
    if (kind) {
      const { message, hint } = folderFileMessage(kind);
      throw new ImportError(message, hint);
    }

    throw new ImportError(
      "The content was not recognised.",
      "Fogo imports its own collections, cURL commands, code snippets, Postman collections and environments, and OpenAPI or Swagger documents.",
    );
  }

  const importer = importerFor(format);
  if (!importer) {
    throw new ImportError(`No importer is available for ${FORMAT_LABELS[format]}.`);
  }

  return importer.parse(input);
}

export { FORMAT_LABELS };
