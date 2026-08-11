import { useEffect, useRef } from "react";

export interface MenuItem {
  id: string;
  label: string;
  icon?: React.ReactNode;
  shortcut?: string;
  danger?: boolean;
  divider?: boolean;
  disabled?: boolean;
  onClick: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: MenuItem[];
  onClose: () => void;
}

export function ContextMenu({ x, y, items, onClose }: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const style: React.CSSProperties = {};
  const menuW = 220;
  const menuH = items.length * 30 + 8;
  style.left = Math.min(x, window.innerWidth - menuW - 8);
  style.top = Math.min(y, window.innerHeight - menuH - 8);

  return (
    <div className="context-menu" ref={ref} style={style} role="menu">
      {items.map((item, i) =>
        item.divider ? (
          <div key={i} className="context-divider" />
        ) : (
          <button
            key={item.id}
            className={`context-item ${item.danger ? "context-item-danger" : ""}`}
            disabled={item.disabled}
            onClick={() => {
              item.onClick();
              onClose();
            }}
            role="menuitem"
          >
            <span className="context-icon">{item.icon}</span>
            <span className="context-label">{item.label}</span>
            {item.shortcut && <span className="context-shortcut">{item.shortcut}</span>}
          </button>
        ),
      )}
    </div>
  );
}
