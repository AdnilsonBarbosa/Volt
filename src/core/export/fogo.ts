/**
 * Fogo's own export format.
 *
 * Documented in `docs/format.md`. Plain JSON, one version field, no compression
 * and no ids — a backup should be readable, diffable and editable by hand years
 * from now, and stable ids would only cause collisions when re-imported.
 */
import { exportableVariables, type ExportFormat, type ExportTree } from "./index";

/** Bumped only when the shape changes in a way an older reader cannot handle. */
export const FOGO_FORMAT_VERSION = 1;

export const fogoFormat: ExportFormat = {
  id: "fogo",
  label: "Fogo collection",
  extension: ".fogo.json",
  description: "Fogo's own format — the most complete, and the one to use for a backup.",

  render(tree: ExportTree): string {
    return JSON.stringify(
      {
        format: "fogo.collection",
        version: FOGO_FORMAT_VERSION,
        exportedAt: new Date().toISOString(),
        collection: {
          name: tree.name,
          description: tree.description,
          folders: tree.folders,
          requests: tree.requests,
        },
        variables: exportableVariables(tree),
      },
      null,
      2,
    );
  },
};
