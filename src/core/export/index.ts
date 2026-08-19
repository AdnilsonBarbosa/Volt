/**
 * Exporting a collection.
 *
 * Three formats, one shape in: the `ExportTree` below, assembled from stored
 * rows. Adding a format is a function, the same way adding an importer is.
 *
 * Fogo's own format is deliberately plain JSON with a version field and no
 * cleverness — it is a backup you can read, diff and edit by hand, which a
 * format nobody can open is not.
 */
import type { AuthConfig, BodySpec, HttpMethod, KeyValue } from "../types";
import type { RequestTests } from "../tests/types";

export interface ExportRequest {
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValue[];
  headers: KeyValue[];
  body: BodySpec;
  auth: AuthConfig;
  /** Only Fogo's own format carries these; Postman and cURL cannot. */
  tests?: RequestTests;
  description?: string;
}

export interface ExportFolder {
  name: string;
  folders: ExportFolder[];
  requests: ExportRequest[];
}

export interface ExportTree {
  name: string;
  description: string;
  folders: ExportFolder[];
  requests: ExportRequest[];
  /** Included so an exported collection carries the values it needs. */
  variables: { name: string; value: string; enabled: boolean; secret: boolean }[];
}

export interface ExportFormat {
  id: string;
  label: string;
  extension: string;
  /** Short line shown next to the choice. */
  description: string;
  render(tree: ExportTree): string;
}

/** Everything in the tree, flattened, keeping order. */
export function allRequests(tree: ExportTree): { request: ExportRequest; path: string[] }[] {
  const out: { request: ExportRequest; path: string[] }[] = [];

  const walk = (folder: ExportFolder, path: string[], depth: number) => {
    if (depth > 25) return;
    const here = [...path, folder.name];
    folder.requests.forEach((request) => out.push({ request, path: here }));
    folder.folders.forEach((child) => walk(child, here, depth + 1));
  };

  tree.requests.forEach((request) => out.push({ request, path: [] }));
  tree.folders.forEach((folder) => walk(folder, [], 0));
  return out;
}

/**
 * A secret's value is never in the frontend, so it cannot be exported — and
 * should not be. The name travels; the value does not.
 */
export function exportableVariables(tree: ExportTree) {
  return tree.variables.map((variable) => ({
    ...variable,
    value: variable.secret ? "" : variable.value,
  }));
}

export { fogoFormat } from "./fogo";
export { postmanFormat } from "./postman";
export { curlFormat } from "./curl";
