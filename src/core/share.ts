/**
 * Hand a snippet to another app.
 *
 * Generated cURL is meant to leave Fogo — into WhatsApp, mail, a ticket.
 * URL schemes (wa.me, mailto) have a hard length cap, so a long token is
 * copied first and the app is opened empty rather than producing a broken link.
 */
import { isTauri } from "./api";

export type ShareChannel = "system" | "whatsapp" | "telegram" | "email";

/** Encoded query strings longer than this are refused by WhatsApp and similar. */
const URL_TEXT_LIMIT = 1800;

export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    // Loaded on click, not at startup: a missing opener binding must not
    // take the whole window down before the shell has rendered.
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  window.open(url, "_blank", "noopener,noreferrer");
}

export function canUseSystemShare(): boolean {
  return typeof navigator !== "undefined" && typeof navigator.share === "function";
}

export async function shareVia(
  channel: ShareChannel,
  payload: { title: string; text: string },
): Promise<"shared" | "copied"> {
  if (channel === "system") {
    await navigator.share({ title: payload.title, text: payload.text });
    return "shared";
  }

  const encoded = encodeURIComponent(payload.text);
  const tooLong = encoded.length > URL_TEXT_LIMIT;

  if (tooLong) await navigator.clipboard.writeText(payload.text);

  const subject = encodeURIComponent(payload.title);
  const url =
    channel === "whatsapp"
      ? tooLong
        ? "https://wa.me/"
        : `https://wa.me/?text=${encoded}`
      : channel === "telegram"
        ? tooLong
          ? "https://t.me/share/url"
          : `https://t.me/share/url?url=&text=${encoded}`
        : tooLong
          ? `mailto:?subject=${subject}`
          : `mailto:?subject=${subject}&body=${encoded}`;

  await openExternal(url);
  return tooLong ? "copied" : "shared";
}
