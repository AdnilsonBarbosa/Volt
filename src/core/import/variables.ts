/**
 * Finding the `{{variables}}` a parsed import refers to.
 *
 * The importers produce requests that still hold their templates; this walks
 * the result and reports every name used, so the UI can say which ones the
 * import defined and which ones are still missing.
 *
 * Names are compared exactly. `tipoDocumentoId` and `tipodocumentoid` are
 * different variables, and folding case would silently merge them.
 */
import type { AuthConfig, BodySpec, KeyValue } from "../types";
import type { ImportResult, ImportedFolder, ImportedRequest } from "./types";

/**
 * Matches `{{name}}`, tolerating whitespace inside the braces.
 *
 * The captured name is trimmed but otherwise untouched, so the case the author
 * wrote is the case we look up.
 */
export const VARIABLE_PATTERN = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

/** Every variable name used in one string. */
export function variablesIn(text: string): string[] {
  if (!text.includes("{{")) return [];
  const names: string[] = [];
  VARIABLE_PATTERN.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = VARIABLE_PATTERN.exec(text)) !== null) {
    const name = match[1].trim();
    if (name !== "" && !names.includes(name)) names.push(name);
  }
  return names;
}

function addFrom(text: string, into: Set<string>) {
  for (const name of variablesIn(text)) into.add(name);
}

function addFromRows(rows: KeyValue[], into: Set<string>) {
  for (const row of rows) {
    addFrom(row.key, into);
    addFrom(row.value, into);
  }
}

function addFromBody(body: BodySpec, into: Set<string>) {
  addFrom(body.raw, into);
  addFromRows(body.form, into);
}

function addFromAuth(auth: AuthConfig, into: Set<string>) {
  addFrom(auth.username, into);
  addFrom(auth.password, into);
  addFrom(auth.token, into);
  addFrom(auth.apiKeyName, into);
  addFrom(auth.apiKeyValue, into);
}

/** Every variable a single request refers to, across all of its fields. */
export function variablesInRequest(request: ImportedRequest): Set<string> {
  const found = new Set<string>();
  addFrom(request.url, found);
  addFromRows(request.params, found);
  addFromRows(request.headers, found);
  addFromBody(request.body, found);
  addFromAuth(request.auth, found);
  return found;
}

/** Every variable referenced anywhere in a parsed import. */
export function collectReferencedVariables(result: ImportResult): Set<string> {
  const found = new Set<string>();

  const walkFolder = (folder: ImportedFolder) => {
    folder.requests.forEach((request) => {
      variablesInRequest(request).forEach((name) => found.add(name));
    });
    folder.folders.forEach(walkFolder);
  };

  for (const collection of result.collections) {
    collection.requests.forEach((request) => {
      variablesInRequest(request).forEach((name) => found.add(name));
    });
    collection.folders.forEach(walkFolder);
  }

  // A variable's own value may reference another.
  for (const environment of result.environments) {
    for (const variable of environment.variables) {
      addFrom(variable.value, found);
    }
  }

  return found;
}

export interface VariableAudit {
  /** Every name used by the imported requests. */
  referenced: string[];
  /** Names the import itself defines. */
  imported: string[];
  /** Referenced but defined nowhere in the import. */
  unresolved: string[];
}

/**
 * Compares what the import uses against what it defines.
 *
 * `known` carries names already present in the workspace — a collection that
 * relies on an environment the user imported earlier is not unresolved.
 */
export function auditVariables(result: ImportResult, known: Iterable<string> = []): VariableAudit {
  const referenced = [...collectReferencedVariables(result)];
  // Both places an import can define a name: the collections it creates, and
  // the environments. Counting only the environments made every collection
  // variable look undefined, and the preview said so.
  const imported = [
    ...new Set([
      ...result.collections.flatMap((c) => c.variables?.map((v) => v.name) ?? []),
      ...result.environments.flatMap((e) => e.variables.map((v) => v.name)),
    ]),
  ];

  const available = new Set([...imported, ...known]);
  return {
    referenced,
    imported,
    unresolved: referenced.filter((name) => !available.has(name)).sort(),
  };
}
