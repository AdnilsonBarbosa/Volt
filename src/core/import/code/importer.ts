/**
 * The code-snippet importer, plugged into Smart Import alongside the file
 * formats so pasting code needs no separate menu.
 */
import { emptyResult, ImportError, type DetectInput, type ImportResult, type Importer } from "../types";
import { CODE_LANGUAGES, detectCodeLanguage, languageById } from "./index";

function nameFor(method: string, url: string): string {
  try {
    const parsed = new URL(url.replace(/\{\{[^}]+\}\}/g, "placeholder"));
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments[segments.length - 1];
    return last ? `${method} ${last}` : `${method} ${parsed.hostname}`;
  } catch {
    return `${method} request`;
  }
}

export const codeImporter: Importer = {
  format: "code",

  detect(input: DetectInput): number {
    // A parsed document is a file format, not a snippet.
    if (input.json !== undefined) return 0;

    const detection = detectCodeLanguage(input.text);
    // cURL has its own importer, which reports higher.
    if (detection.language?.id === "curl") return 0;
    return detection.confidence;
  },

  parse(input: DetectInput): ImportResult {
    const detection = detectCodeLanguage(input.text);
    if (!detection.language) {
      throw new ImportError(
        "The language of this snippet was not recognised.",
        `Volt reads ${CODE_LANGUAGES.map((l) => l.label).join(", ")}.`,
      );
    }

    let parsed;
    try {
      parsed = detection.language.parse(input.text);
    } catch (error) {
      throw new ImportError(
        `This ${detection.language.label} snippet could not be read.`,
        error instanceof Error
          ? `${error.message}. Values built at runtime cannot be imported.`
          : undefined,
      );
    }

    const result = emptyResult("code");
    result.warnings = parsed.warnings;
    result.collections = [
      {
        name: "Imported",
        description: "",
        folders: [],
        requests: [
          {
            name: nameFor(parsed.method, parsed.url),
            method: parsed.method,
            url: parsed.url,
            params: parsed.params,
            headers: parsed.headers,
            body: parsed.body,
            auth: parsed.auth,
          },
        ],
      },
    ];

    return result;
  },
};

export { detectCodeLanguage, languageById, CODE_LANGUAGES };
