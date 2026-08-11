/**
 * The generator registry.
 *
 * Adding a language means writing one file and adding it to this list — no
 * conditionals anywhere else.
 */
import { curlGenerator } from "./generators/shell";
import { axiosGenerator, fetchGenerator } from "./generators/javascript";
import { pythonRequestsGenerator } from "./generators/python";
import {
  javaHttpClientGenerator,
  springRestClientGenerator,
  springWebClientGenerator,
} from "./generators/java";
import { csharpHttpClientGenerator } from "./generators/dotnet";
import { phpCurlGenerator } from "./generators/php";
import { goHttpGenerator } from "./generators/go";
import { dartHttpGenerator, dioGenerator } from "./generators/dart";
import { normalize, type NormalizeOptions } from "./normalize";
import type { CodeGenerator, GeneratedCode, NormalizedRequest } from "./types";
import type { RequestSpec } from "../types";

export const GENERATORS: CodeGenerator[] = [
  curlGenerator,
  javaHttpClientGenerator,
  springRestClientGenerator,
  springWebClientGenerator,
  fetchGenerator,
  axiosGenerator,
  pythonRequestsGenerator,
  csharpHttpClientGenerator,
  phpCurlGenerator,
  goHttpGenerator,
  dartHttpGenerator,
  dioGenerator,
];

export const DEFAULT_GENERATOR = curlGenerator.id;

export function generatorById(id: string): CodeGenerator | null {
  return GENERATORS.find((generator) => generator.id === id) ?? null;
}

/** Generators grouped by language, for a two-level selector. */
export function generatorGroups(): { group: string; generators: CodeGenerator[] }[] {
  const groups = new Map<string, CodeGenerator[]>();
  for (const generator of GENERATORS) {
    const list = groups.get(generator.group) ?? [];
    list.push(generator);
    groups.set(generator.group, list);
  }
  return [...groups.entries()].map(([group, generators]) => ({ group, generators }));
}

export interface GenerateResult extends GeneratedCode {
  /** File name suggested for saving, e.g. `create-user.py`. */
  fileName: string;
  request: NormalizedRequest;
}

export function generateCode(
  spec: RequestSpec,
  generatorId: string,
  options: NormalizeOptions,
): GenerateResult {
  const generator = generatorById(generatorId) ?? curlGenerator;
  const request = normalize(spec, options);

  return {
    code: generator.generate(request),
    extension: generator.extension,
    language: generator.language,
    fileName: `${request.slug}${generator.extension}`,
    request,
  };
}

export { normalize };
export type { CodeGenerator, NormalizedRequest, NormalizeOptions };
