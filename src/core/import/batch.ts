/**
 * Importing many files in one go.
 *
 * Exporting a Postman workspace gives you one JSON per collection and one per
 * environment. Importing them one at a time is the same work repeated twenty
 * times, so this parses the whole set, reports what each file turned out to be,
 * and hands back a single result to write.
 *
 * Nothing here touches storage: it parses and merges, and the caller persists.
 * A file that fails to parse is reported and skipped — one bad export must not
 * throw away the nineteen that were fine.
 */
import { parseImport } from "./detect";
import {
  emptyResult,
  ImportError,
  type ImportFormat,
  type ImportResult,
  type ImportWarning,
} from "./types";

export interface BatchFile {
  name: string;
  text: string;
}

/** What one file in the batch turned out to be. */
export interface BatchEntry {
  fileName: string;
  format: ImportFormat | null;
  /** Counts for the preview; null when the file could not be read. */
  collections: number;
  environments: number;
  requests: number;
  error: { message: string; hint?: string } | null;
}

export type DuplicateKind = "collection" | "environment";

export interface Duplicate {
  kind: DuplicateKind;
  name: string;
  /** `workspace` — already in Volt. `batch` — the files repeat it themselves. */
  against: "workspace" | "batch";
}

export interface BatchOutcome {
  entries: BatchEntry[];
  /** Everything that parsed, as one importable result. */
  merged: ImportResult;
  duplicates: Duplicate[];
  /** Files that could not be parsed at all. */
  failed: number;
}

export interface ExistingNames {
  collections: string[];
  environments: string[];
}

function countRequests(result: ImportResult): number {
  const inFolder = (folders: { folders: unknown[]; requests: unknown[] }[]): number =>
    folders.reduce(
      (total, folder) =>
        total +
        folder.requests.length +
        inFolder(folder.folders as { folders: unknown[]; requests: unknown[] }[]),
      0,
    );

  return result.collections.reduce(
    (total, collection) => total + collection.requests.length + inFolder(collection.folders),
    0,
  );
}

/**
 * Keeps a warning traceable once results are merged.
 *
 * "Users / Create user" is unambiguous inside one file and useless across
 * twenty, so the file name goes in front.
 */
function scopeWarnings(warnings: ImportWarning[], fileName: string): ImportWarning[] {
  return warnings.map((warning) => ({
    ...warning,
    scope: warning.scope ? `${fileName} › ${warning.scope}` : fileName,
  }));
}

/**
 * Parses every file and merges what succeeded.
 *
 * `existing` is used only to flag duplicates in the preview — nothing is
 * renamed or skipped here. Deciding what to do about a clash is the caller's,
 * and `persistImport` already gives imported names a unique suffix.
 */
export function parseBatch(files: BatchFile[], existing: ExistingNames): BatchOutcome {
  const entries: BatchEntry[] = [];
  const merged = emptyResult("volt");
  const duplicates: Duplicate[] = [];
  let failed = 0;

  // Names seen so far in this batch, to catch a set that repeats itself.
  const seenCollections = new Set<string>();
  const seenEnvironments = new Set<string>();

  const existingCollections = new Set(existing.collections);
  const existingEnvironments = new Set(existing.environments);

  for (const file of files) {
    try {
      const result = parseImport(file.text, { fileName: file.name });

      entries.push({
        fileName: file.name,
        format: result.format,
        collections: result.collections.length,
        environments: result.environments.length,
        requests: countRequests(result),
        error: null,
      });

      for (const collection of result.collections) {
        if (existingCollections.has(collection.name)) {
          duplicates.push({ kind: "collection", name: collection.name, against: "workspace" });
        } else if (seenCollections.has(collection.name)) {
          duplicates.push({ kind: "collection", name: collection.name, against: "batch" });
        }
        seenCollections.add(collection.name);
      }

      for (const environment of result.environments) {
        if (existingEnvironments.has(environment.name)) {
          duplicates.push({ kind: "environment", name: environment.name, against: "workspace" });
        } else if (seenEnvironments.has(environment.name)) {
          duplicates.push({ kind: "environment", name: environment.name, against: "batch" });
        }
        seenEnvironments.add(environment.name);
      }

      merged.collections.push(...result.collections);
      merged.environments.push(...result.environments);
      merged.warnings.push(...scopeWarnings(result.warnings, file.name));
    } catch (error) {
      failed += 1;
      const known = error instanceof ImportError;
      entries.push({
        fileName: file.name,
        format: null,
        collections: 0,
        environments: 0,
        requests: 0,
        error: {
          message: known ? error.message : "This file could not be read.",
          hint: known ? error.hint : undefined,
        },
      });
    }
  }

  return { entries, merged, duplicates, failed };
}

/** Totals for the preview line. */
export function batchTotals(outcome: BatchOutcome): {
  collections: number;
  environments: number;
  requests: number;
} {
  return {
    collections: outcome.merged.collections.length,
    environments: outcome.merged.environments.length,
    requests: countRequests(outcome.merged),
  };
}
