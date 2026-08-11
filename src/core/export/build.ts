/**
 * Assembling an `ExportTree` from stored rows.
 *
 * Kept apart from the formats: they render a tree, this builds one. The
 * requests arrive already loaded, because the sidebar tree only carries
 * summaries and an export needs the payloads.
 */
import type { Environment, SavedRequest, WorkspaceTree } from "../storage";
import { fromSavedRequest } from "../storage";
import { hasTests } from "../tests/types";
import type { ExportFolder, ExportRequest, ExportTree } from "./index";

const bySortOrder = <T extends { sortOrder: number }>(a: T, b: T) => a.sortOrder - b.sortOrder;

function toExportRequest(saved: SavedRequest): ExportRequest {
  const spec = fromSavedRequest(saved);
  return {
    name: spec.name,
    method: spec.method,
    url: spec.url,
    params: spec.params,
    headers: spec.headers,
    body: spec.body,
    auth: spec.auth,
    ...(hasTests(spec.tests) ? { tests: spec.tests } : {}),
  };
}

/**
 * Builds the tree for one collection.
 *
 * Returns null when the collection has gone — deleted in another window while
 * the dialog was open.
 */
export function buildExportTree(
  tree: WorkspaceTree,
  collectionId: string,
  loaded: Record<string, SavedRequest>,
  environment: Environment | null,
): ExportTree | null {
  const collection = tree.collections.find((c) => c.id === collectionId);
  if (!collection) return null;

  const requestsIn = (folderId: string | null): ExportRequest[] =>
    tree.requests
      .filter((r) => r.collectionId === collectionId && r.folderId === folderId)
      .sort(bySortOrder)
      .map((summary) => loaded[summary.id])
      .filter((saved): saved is SavedRequest => saved !== undefined)
      .map(toExportRequest);

  const foldersIn = (parentFolderId: string | null, depth: number): ExportFolder[] => {
    if (depth > 25) return [];
    return tree.folders
      .filter((f) => f.collectionId === collectionId && f.parentFolderId === parentFolderId)
      .sort(bySortOrder)
      .map((folder) => ({
        name: folder.name,
        requests: requestsIn(folder.id),
        folders: foldersIn(folder.id, depth + 1),
      }));
  };

  return {
    name: collection.name,
    description: collection.description,
    requests: requestsIn(null),
    folders: foldersIn(null, 0),
    // The active environment travels with the export so the variables the
    // requests use are named in the file.
    variables: (environment?.variables ?? []).map((variable) => ({
      name: variable.name,
      value: variable.value,
      enabled: variable.enabled,
      secret: variable.secret,
    })),
  };
}
