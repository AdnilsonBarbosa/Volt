import { useMemo } from "react";
import { useLibraryStore } from "../../store/libraryStore";
import type { Folder } from "../../core/storage";

interface LocationPickerProps {
  collectionId: string;
  folderId: string | null;
  onChange: (value: { collectionId: string; folderId: string | null }) => void;
  /** Hides a folder and its descendants — nothing may move inside itself. */
  excludeFolderId?: string;
}

interface FlatFolder {
  id: string;
  name: string;
  depth: number;
}

/** Depth-first order with indentation, so nesting is readable in a flat select. */
function flattenFolders(
  folders: Folder[],
  collectionId: string,
  excludeId?: string,
): FlatFolder[] {
  const inCollection = folders.filter((f) => f.collectionId === collectionId);
  const out: FlatFolder[] = [];

  const walk = (parentId: string | null, depth: number) => {
    inCollection
      .filter((f) => f.parentFolderId === parentId)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .forEach((folder) => {
        if (folder.id === excludeId) return;
        out.push({ id: folder.id, name: folder.name, depth });
        walk(folder.id, depth + 1);
      });
  };

  walk(null, 0);
  return out;
}

export function LocationPicker({
  collectionId,
  folderId,
  onChange,
  excludeFolderId,
}: LocationPickerProps) {
  const collections = useLibraryStore((s) => s.tree.collections);
  const folders = useLibraryStore((s) => s.tree.folders);

  const options = useMemo(
    () => flattenFolders(folders, collectionId, excludeFolderId),
    [folders, collectionId, excludeFolderId],
  );

  return (
    <>
      <label className="field">
        <span className="field-label">Collection</span>
        <select
          className="select field-control"
          value={collectionId}
          onChange={(e) => onChange({ collectionId: e.target.value, folderId: null })}
        >
          {collections.map((collection) => (
            <option key={collection.id} value={collection.id}>
              {collection.name}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span className="field-label">Folder</span>
        <select
          className="select field-control"
          value={folderId ?? ""}
          onChange={(e) => onChange({ collectionId, folderId: e.target.value || null })}
          disabled={options.length === 0}
        >
          <option value="">
            {options.length === 0 ? "No folders — saves at the root" : "Collection root"}
          </option>
          {options.map((folder) => (
            <option key={folder.id} value={folder.id}>
              {`${"  ".repeat(folder.depth)}${folder.name}`}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
