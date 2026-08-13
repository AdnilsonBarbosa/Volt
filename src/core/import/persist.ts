/**
 * Writes a parsed import into storage.
 *
 * Kept apart from the parsers on purpose: they turn text into a tree, this
 * turns a tree into rows. Nothing is written until the user confirms the
 * preview, and existing collections are never touched — an import only ever
 * adds.
 */
import * as api from "../storage";
import type { ImportResult, ImportedFolder, ImportedRequest } from "./types";
import { emptyAuth } from "../types";
import { emptyTests } from "../tests/types";

export interface PersistOutcome {
  collections: number;
  folders: number;
  requests: number;
  environments: number;
  variables: number;
  /** Collection ids created, so the UI can open the first one. */
  collectionIds: string[];
  /** Environment ids created, so the UI can activate one. */
  environmentIds: string[];
  /** Problems hit while writing, as opposed to while parsing. */
  failures: string[];
}

/** Makes a name unique against what the workspace already has. */
function uniqueName(desired: string, taken: Set<string>): string {
  const base = desired.trim() === "" ? "Imported" : desired.trim();
  if (!taken.has(base)) {
    taken.add(base);
    return base;
  }

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base} (${suffix})`;
    if (!taken.has(candidate)) {
      taken.add(candidate);
      return candidate;
    }
  }
  const fallback = `${base} (${Date.now()})`;
  taken.add(fallback);
  return fallback;
}

function toRequestInput(
  request: ImportedRequest,
  collectionId: string,
  folderId: string | null,
): api.RequestInput {
  return {
    collectionId,
    folderId,
    name: request.name,
    method: request.method,
    url: request.url,
    params: request.params,
    headers: request.headers,
    body: request.body,
    settings: { timeoutMs: 30000, followRedirects: true },
    auth: request.auth ?? emptyAuth(),
    // Only Volt's own format carries these; everything else imports none.
    tests: request.tests ?? emptyTests(),
  };
}

/**
 * Creates every row the result describes.
 *
 * Each write is awaited individually rather than batched: a single bad request
 * in a 400-request collection should cost that one request, not the import.
 * Failures are collected and reported.
 */
export async function persistImport(
  result: ImportResult,
  workspaceId: string,
  existing: { collections: string[]; environments: string[] },
): Promise<PersistOutcome> {
  const outcome: PersistOutcome = {
    collections: 0,
    folders: 0,
    requests: 0,
    environments: 0,
    variables: 0,
    collectionIds: [],
    environmentIds: [],
    failures: [],
  };

  const collectionNames = new Set(existing.collections);
  const environmentNames = new Set(existing.environments);

  for (const imported of result.collections) {
    // An empty collection carries nothing worth a row.
    if (imported.requests.length === 0 && imported.folders.length === 0) continue;

    let collectionId: string;
    try {
      const created = await api.createCollection(
        workspaceId,
        uniqueName(imported.name, collectionNames),
        imported.description,
      );
      collectionId = created.id;
      outcome.collections += 1;
      outcome.collectionIds.push(created.id);
    } catch {
      outcome.failures.push(`Collection "${imported.name}" could not be created.`);
      continue;
    }

    // The collection's own variables, before its requests: this is what makes
    // an imported collection resolve `{{baseUrl}}` the moment it opens, with
    // nothing selected. A failure here costs the variables, not the import.
    if (imported.variables && imported.variables.length > 0) {
      try {
        const layer = await api.getCollectionVariables(collectionId);
        await api.setEnvironmentVariables(
          layer.id,
          imported.variables.map((variable, index) => ({
            id: `${layer.id}-${index}`,
            name: variable.name,
            value: variable.value,
            secret: variable.secret,
            enabled: variable.enabled,
            sortOrder: index,
            // Imported values are new, so secrets must actually be written.
            secretDirty: variable.secret,
          })),
        );
        outcome.variables += imported.variables.length;
      } catch {
        outcome.failures.push(
          `The variables for "${imported.name}" could not be saved. Its requests will show ` +
            `{{variables}} as missing until they are entered.`,
        );
      }
    }

    for (const request of imported.requests) {
      await writeRequest(request, collectionId, null, outcome);
    }
    for (const folder of imported.folders) {
      await writeFolder(folder, collectionId, null, outcome);
    }
  }

  for (const imported of result.environments) {
    if (imported.variables.length === 0) continue;

    try {
      const created = await api.createEnvironment(
        workspaceId,
        uniqueName(imported.name, environmentNames),
      );

      await api.setEnvironmentVariables(
        created.id,
        imported.variables.map((variable, index) => ({
          id: `${created.id}-${index}`,
          name: variable.name,
          value: variable.value,
          secret: variable.secret,
          enabled: variable.enabled,
          sortOrder: index,
          // Imported values are new, so secrets must actually be written.
          secretDirty: variable.secret,
        })),
      );

      outcome.environments += 1;
      outcome.environmentIds.push(created.id);
      outcome.variables += imported.variables.length;
    } catch {
      outcome.failures.push(`Environment "${imported.name}" could not be created.`);
    }
  }

  return outcome;
}

async function writeFolder(
  folder: ImportedFolder,
  collectionId: string,
  parentFolderId: string | null,
  outcome: PersistOutcome,
): Promise<void> {
  let folderId: string;
  try {
    const created = await api.createFolder(collectionId, parentFolderId, folder.name);
    folderId = created.id;
    outcome.folders += 1;
  } catch {
    outcome.failures.push(`Folder "${folder.name}" could not be created.`);
    return;
  }

  for (const request of folder.requests) {
    await writeRequest(request, collectionId, folderId, outcome);
  }
  for (const child of folder.folders) {
    await writeFolder(child, collectionId, folderId, outcome);
  }
}

async function writeRequest(
  request: ImportedRequest,
  collectionId: string,
  folderId: string | null,
  outcome: PersistOutcome,
): Promise<void> {
  try {
    await api.createRequest(toRequestInput(request, collectionId, folderId));
    outcome.requests += 1;
  } catch {
    outcome.failures.push(`Request "${request.name}" could not be created.`);
  }
}
