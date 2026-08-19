/**
 * Recognising a file that belongs to a **collection folder**.
 *
 * A collection folder is read by choosing the folder, not by importing one of
 * the files inside it — a single request file has no idea which collection it
 * belongs to, and the manifest has no requests in it. Neither is importable on
 * its own, and both look enough like something importable to be dropped into
 * the import dialog by anyone who has just seen the folder.
 *
 * So they are recognised here, and answered with what to do instead. This is
 * consulted **only after every importer has declined**, so it can never hijack
 * a file that would otherwise have imported.
 */

export type FolderFileKind = "manifest" | "request" | "folder" | "environment";

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === "string";

/**
 * Which file of a collection folder this is, if it is one.
 *
 * Each test is written tightly enough that an unrelated document does not
 * match: the cost of a false positive is a helpful message replacing a real
 * import, which would be worse than the generic failure it replaces.
 */
export function folderFileKind(json: unknown): FolderFileKind | null {
  if (!isObject(json)) return null;

  // fogo.json — the manifest. Folders written by the first build carry the
  // single-file marker, so the shape decides: a manifest names the collection
  // directly, an export nests it under `collection`.
  // Both spellings, because a folder written before the rename is still a
  // folder — dropping one into the import dialog must get the same answer.
  const format = isText(json.format) ? json.format : "";
  if (format === "fogo.collection.folder" || format === "volt.collection.folder") {
    return "manifest";
  }
  const shared = format === "fogo.collection" || format === "volt.collection";
  if (shared && json.collection === undefined && isText(json.name)) {
    return "manifest";
  }

  // A request file: method, url and a body, with none of the nesting that a
  // Postman item or an OpenAPI path would have.
  if (
    isText(json.method) &&
    isText(json.url) &&
    isObject(json.body) &&
    json.item === undefined &&
    json.request === undefined
  ) {
    return "request";
  }

  // folder.json — a name and nothing else at all.
  if (Object.keys(json).length === 1 && isText(json.name)) return "folder";

  // environments/<name>.json — ours uses `variables`; Postman uses `values`.
  if (
    isText(json.name) &&
    Array.isArray(json.variables) &&
    json.values === undefined &&
    format === ""
  ) {
    return "environment";
  }

  return null;
}

/** What to tell someone who dropped one of these into the import dialog. */
export function folderFileMessage(kind: FolderFileKind): { message: string; hint: string } {
  const useTheFolder =
    "Collection folders are opened whole: use the folder button above the collection list and choose the folder itself, not a file inside it.";

  switch (kind) {
    case "manifest":
      return {
        message: "This is the manifest of a Fogo collection folder, not an exported collection.",
        hint: `It names the collection but holds none of its requests — those are the other files beside it. ${useTheFolder}`,
      };
    case "request":
      return {
        message: "This is one request from a Fogo collection folder.",
        hint: `A single request file does not say which collection it belongs to. ${useTheFolder}`,
      };
    case "folder":
      return {
        message: "This is a folder marker from a Fogo collection folder.",
        hint: useTheFolder,
      };
    case "environment":
      return {
        message: "This is an environment from a Fogo collection folder.",
        hint: `Environments come in with the collection they sit beside. ${useTheFolder}`,
      };
  }
}
