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
