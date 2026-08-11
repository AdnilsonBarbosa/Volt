import { useState } from "react";
import { X, Copy } from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { closeTabSafely, closeTabsSafely, saveTab, saveTabAs } from "../../store/requestActions";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { TruncatedName } from "../ui/TruncatedName";
import type { HttpMethod } from "../../core/types";

function MethodBadge({ method }: { method: HttpMethod }) {
  return <span className={`method-tab method-${method.toLowerCase()}`}>{method}</span>;
}

export function RequestTabs() {
  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const duplicateTab = useAppStore((s) => s.duplicateTab);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);

  if (tabs.length === 0) return null;

  const menuFor = (tabId: string): MenuItem[] => [
    {
      id: "save",
      label: "Save",
      shortcut: "Ctrl S",
      onClick: () => void saveTab(tabId),
    },
    {
      id: "save-as",
      label: "Save As…",
      shortcut: "Ctrl ⇧ S",
      onClick: () => void saveTabAs(tabId),
    },
    { id: "d0", label: "", divider: true, onClick: () => {} },
    { id: "close", label: "Close", shortcut: "Ctrl W", onClick: () => void closeTabSafely(tabId) },
    {
      id: "close-others",
      label: "Close Others",
      disabled: tabs.length < 2,
      onClick: () => void closeTabsSafely(tabs.filter((t) => t.id !== tabId).map((t) => t.id)),
    },
    {
      id: "close-all",
      label: "Close All",
      onClick: () => void closeTabsSafely(tabs.map((t) => t.id)),
    },
    { id: "d1", label: "", divider: true, onClick: () => {} },
    { id: "duplicate", label: "Duplicate", onClick: () => duplicateTab(tabId) },
  ];

  return (
    <div className="request-tabs">
      <div className="request-tabs-scroll">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              className={`rtab ${active ? "rtab-active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
              onAuxClick={(e) => {
                if (e.button === 1) void closeTabSafely(tab.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setActiveTab(tab.id);
                setMenu({ x: e.clientX, y: e.clientY, items: menuFor(tab.id) });
              }}
              role="tab"
              aria-selected={active}
              // The name is what gets clipped, so it leads the tooltip; the
              // URL follows for the case of two tabs with the same name.
              title={
                tab.request.url
                  ? `${tab.request.name}\n${tab.request.url}`
                  : tab.request.name
              }
            >
              <MethodBadge method={tab.request.method} />
              <TruncatedName name={tab.request.name} className="rtab-name" />
              {tab.dirty && (
                <span
                  className="rtab-dirty"
                  title="Unsaved changes"
                  aria-label="Unsaved changes"
                />
              )}
              <button
                className="rtab-close"
                aria-label={`Close ${tab.request.name}`}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTabSafely(tab.id);
                }}
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>

      <div className="request-tabs-actions">
        <button
          title="Duplicate active tab"
          onClick={() => activeTabId && duplicateTab(activeTabId)}
        >
          <Copy size={13} />
        </button>
        <button
          title="Close all tabs"
          onClick={() => void closeTabsSafely(tabs.map((t) => t.id))}
        >
          <X size={13} />
        </button>
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
