/**
 * Choosing a file to upload.
 *
 * The webview deliberately cannot see absolute paths — an `<input type="file">`
 * yields a `File` whose real location is hidden. Sending an upload needs the
 * path, so the native picker is the only honest route, and it also means the
 * user explicitly grants access to each file they attach.
 */
import { open } from "@tauri-apps/plugin-dialog";
import { isTauri } from "./api";

/**
 * Opens the OS file picker.
 *
 * Returns null when the user cancels, or when there is no desktop shell to ask
 * (a browser preview, or a test).
 */
export async function chooseFile(): Promise<string | null> {
  if (!isTauri()) return null;

  try {
    const chosen = await open({ multiple: false, directory: false });
    // The plugin returns a string, an array, or null depending on the options.
    if (typeof chosen === "string") return chosen;
    if (Array.isArray(chosen)) return chosen[0] ?? null;
    return null;
  } catch {
    // A picker that fails to open must not take the request editor down.
    return null;
  }
}

/**
 * Opens the OS folder picker.
 *
 * A folder rather than a file, for the git-backed collection format: the whole
 * point is that Volt owns a directory the user has explicitly chosen.
 */
export async function chooseFolder(title?: string): Promise<string | null> {
  if (!isTauri()) return null;

  try {
    const chosen = await open({ multiple: false, directory: true, title });
    if (typeof chosen === "string") return chosen;
    if (Array.isArray(chosen)) return chosen[0] ?? null;
    return null;
  } catch {
    return null;
  }
}

/**
 * Hands a generated text file to the user.
 *
 * A blob and a synthetic link rather than a native save dialog: the webview
 * can produce the bytes itself, and this route needs no filesystem permission
 * for a file Volt has just written from data the user already had.
 *
 * Returns false only if the document is not available — in a test, say.
 */
export function downloadTextFile(
  name: string,
  contents: string,
  mime = "text/plain;charset=utf-8",
): boolean {
  if (typeof document === "undefined" || typeof URL.createObjectURL !== "function") return false;

  const url = URL.createObjectURL(new Blob([contents], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  // Released immediately: the click has already handed the blob over, and a
  // URL left alive keeps the whole file in memory for the rest of the session.
  URL.revokeObjectURL(url);
  return true;
}
