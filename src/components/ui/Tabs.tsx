import { useLayoutEffect, useRef } from "react";

interface TabItem {
  id: string;
  label: React.ReactNode;
  badge?: string;
  /** Subtle marker for "this tab has content" when a count would be noise. */
  dot?: boolean;
  /** Colours the badge red — something in here needs attention. */
  danger?: boolean;
}

interface TabsProps {
  items: TabItem[];
  activeId: string;
  onChange: (id: string) => void;
}

export function Tabs({ items, activeId, onChange }: TabsProps) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Matched by dataset rather than a selector: tab ids are arbitrary strings
    // and would otherwise need escaping.
    const active = Array.from(el.querySelectorAll<HTMLElement>("[data-tab-id]")).find(
      (node) => node.dataset.tabId === activeId,
    );
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId]);

  return (
    <div className="tabs" ref={ref} role="tablist">
      {items.map((item) => (
        <button
          key={item.id}
          role="tab"
          data-tab-id={item.id}
          aria-selected={item.id === activeId}
          className={`tab ${item.id === activeId ? "tab-active" : ""}`}
          onClick={() => onChange(item.id)}
        >
          <span>{item.label}</span>
          {item.badge != null && (
            <span className={`tab-badge ${item.danger ? "tab-badge-danger" : ""}`}>
              {item.badge}
            </span>
          )}
          {item.dot && <span className="tab-dot" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}
