/**
 * Writing captured values into an environment.
 *
 * Shared by the two ways a request is sent — the editor and the collection
 * runner — because a rule that says "save to Staging" has to mean the same
 * thing in both. Keeping a copy in each was how the runner ended up capturing
 * into memory only, so the value vanished when Fogo closed.
 */
import { captureToEnvironment } from "../storage";
import { notify } from "../notify";
import { useLibraryStore } from "../../store/libraryStore";
import type { CapturedVariable } from "./types";

/**
 * Failures are reported by name only. The value is never put in a message, a
 * console line or a toast — a capture is usually a token, and this is the one
 * place in the send path that handles the real value in the webview.
 *
 * One failure does not stop the rest: a vault that refuses one secret should
 * not silently drop the plain variables captured beside it.
 */
export async function persistCaptures(
  environmentId: string,
  variables: CapturedVariable[],
): Promise<void> {
  const failed: string[] = [];

  for (const variable of variables) {
    try {
      await captureToEnvironment(environmentId, variable.name, variable.value, variable.secret);
    } catch {
      failed.push(variable.name);
    }
  }

  if (failed.length > 0) {
    // Not "could not save": the runtime scope already has these, so they work
    // now and are gone at the next start. Saying only that it failed is what
    // makes a working `{{token}}` look like a lie.
    notify(
      `${failed.join(", ")} kept for this session only — could not be written to the environment`,
      "warning",
    );
  }

  // The environment panel is showing the old values until this lands.
  await useLibraryStore.getState().refreshEnvironments();
}
