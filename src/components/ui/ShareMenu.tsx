import { useRef, useState } from "react";
import { Share2 } from "lucide-react";
import { ContextMenu, type MenuItem } from "./ContextMenu";
import { canUseSystemShare, shareVia, type ShareChannel } from "../../core/share";
import { notify } from "../../core/notify";

interface ShareMenuProps {
  title: string;
  text: string;
  disabled?: boolean;
  className?: string;
}

/**
 * Share a snippet via WhatsApp, Telegram, email, or the system share sheet.
 *
 * Lives next to Copy: the same text, a different destination. A click opens a
 * small menu rather than firing a single app, because "share" is not one place.
 */
export function ShareMenu({ title, text, disabled = false, className = "tool-btn" }: ShareMenuProps) {
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  const send = async (channel: ShareChannel) => {
    try {
      const result = await shareVia(channel, { title, text });
      if (result === "copied") {
        notify("Copied. Paste it in the chat — the snippet was too long for a link.", "success");
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return;
      notify("Could not share", "error");
    }
  };

  const items: MenuItem[] = [
    ...(canUseSystemShare()
      ? [{ id: "system", label: "Share…", onClick: () => void send("system") }]
      : []),
    { id: "whatsapp", label: "WhatsApp", onClick: () => void send("whatsapp") },
    { id: "telegram", label: "Telegram", onClick: () => void send("telegram") },
    { id: "email", label: "Email", onClick: () => void send("email") },
  ];

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        disabled={disabled || text.trim() === ""}
        title="Share"
        onClick={() => {
          const rect = buttonRef.current?.getBoundingClientRect();
          if (rect) setMenu({ x: rect.left, y: rect.bottom + 4 });
        }}
      >
        <Share2 size={13} />
        Share
      </button>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
    </>
  );
}
