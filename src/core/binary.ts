/**
 * Reaching the bytes of a binary response.
 *
 * A response body that is not text never becomes a JavaScript string: it stays
 * in Rust and is fetched here as base64, decoded straight into a `Uint8Array`.
 * Saving goes the other way — the path is sent to Rust and Rust writes its own
 * copy of the bytes, so what lands on disk is what the server sent and not a
 * re-encoding of a round trip.
 */
import { invoke } from "@tauri-apps/api/core";
import { save } from "@tauri-apps/plugin-dialog";
import { isTauri } from "./api";

/** What kind of viewer a response deserves. Mirrors Rust's `BodyKind`. */
export type BodyKind = "text" | "pdf" | "image" | "binary";

/**
 * Decodes base64 without a round trip through a string per byte.
 *
 * `atob` gives one character per byte; copying those char codes into a typed
 * array is the fastest route available in a webview and avoids the 2× memory
 * cost of building an intermediate array of numbers.
 */
function decodeBase64(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** The bytes of a response, or null when they are no longer held. */
export async function responseBytes(requestId: string): Promise<Uint8Array | null> {
  if (!isTauri()) return null;
  try {
    const encoded = await invoke<string>("response_bytes", { requestId });
    return decodeBase64(encoded);
  } catch {
    // The store is bounded, so an older response can legitimately be gone.
    return null;
  }
}

export interface SaveOutcome {
  /** Absent when the user cancelled the dialog. */
  path: string | null;
  bytes: number;
}

/**
 * Asks where to put the file, then has Rust write it.
 *
 * The suggested name comes from the response — `Content-Disposition`, or the
 * URL's last segment — so the common case is one keystroke.
 */
export async function saveResponse(
  requestId: string,
  suggestedName: string,
): Promise<SaveOutcome> {
  if (!isTauri()) return { path: null, bytes: 0 };

  const path = await save({ defaultPath: suggestedName });
  if (!path) return { path: null, bytes: 0 };

  const bytes = await invoke<number>("save_response", { requestId, path });
  return { path, bytes };
}

/**
 * A name to save under.
 *
 * The server's suggestion wins; otherwise the URL's last path segment, with an
 * extension that matches what the bytes actually are.
 */
export function suggestedFilename(
  filename: string | null | undefined,
  url: string,
  kind: BodyKind,
): string {
  if (filename && filename.trim() !== "") return filename;

  const extension = kind === "pdf" ? "pdf" : kind === "image" ? "img" : "bin";

  // Skip the scheme and the host: `https://api.dev/` is not a filename.
  const path = url.split("?")[0] ?? url;
  const afterScheme = path.includes("://") ? path.split("://")[1] : path;
  const slash = afterScheme.indexOf("/");
  const segments = slash === -1 ? [] : afterScheme.slice(slash + 1).split("/");
  const last = segments.filter((segment) => segment !== "").pop();

  if (!last) return `response.${extension}`;
  return last.includes(".") ? last : `${last}.${extension}`;
}

/** A label for a type with no viewer, so the card can say what it holds. */
export function describeContentType(contentType: string | null): string {
  const media = (contentType ?? "").split(";")[0].trim().toLowerCase();

  const known: Record<string, string> = {
    "application/zip": "ZIP archive",
    "application/x-zip-compressed": "ZIP archive",
    "application/gzip": "Gzip archive",
    "application/x-tar": "TAR archive",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
      "Excel spreadsheet",
    "application/vnd.ms-excel": "Excel spreadsheet",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
      "Word document",
    "application/msword": "Word document",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation":
      "PowerPoint presentation",
    "application/octet-stream": "Binary file",
    "audio/mpeg": "MP3 audio",
    "video/mp4": "MP4 video",
  };

  if (known[media]) return known[media];
  if (media.startsWith("audio/")) return "Audio file";
  if (media.startsWith("video/")) return "Video file";
  if (media !== "") return media;
  return "Binary file";
}
