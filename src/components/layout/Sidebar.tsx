import { useEffect, useState } from "react";
import {
  FolderOpen,
  Globe,
  History,
  Braces,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { useAppStore } from "../../store/appStore";
import { persistSidebar } from "../../store/libraryStore";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { useDragResize } from "../../hooks/useDragResize";
import { CollectionTree } from "../sidebar/CollectionTree";
import { HistoryPanel } from "../sidebar/HistoryPanel";
import { EnvironmentPanel } from "../sidebar/EnvironmentPanel";

type NavId = "collections" | "environments" | "history" | "apis";

const NAV_ITEMS: { id: NavId; label: string; icon: React.ReactNode }[] = [
  { id: "collections", label: "Collections", icon: <FolderOpen size={14} /> },
  { id: "environments", label: "Environments", icon: <Globe size={14} /> },
  { id: "history", label: "History", icon: <History size={14} /> },
  { id: "apis", label: "APIs", icon: <Braces size={14} /> },
];

/**
 * Sections that are not built yet.
 *
 * There is no Tests section: assertions belong to the request that owns them,
 * and a run reports them. A separate list would be a second place to look.
 */
const NAV_PHASE: Partial<Record<NavId, string>> = {
  apis: "API definitions arrive in a later phase.",
};

/**
 * The narrowest sidebar that still fits all four nav labels.
 *
 * Four segments share the panel, so the longest label — "Environments" —
 * decides: roughly 12 characters at 11px plus its icon and padding, times
 * four, plus the panel's own padding.
 */
const NAV_LABEL_MIN_WIDTH = 300;

export function Sidebar() {
  const collapsed = useAppStore((s) => s.sidebarCollapsed);
  const setCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const width = useAppStore((s) => s.sidebarWidth);
  const setWidth = useAppStore((s) => s.setSidebarWidth);
  const newTab = useAppStore((s) => s.newTab);

  const [activeNav, setActiveNav] = useState<NavId>("collections");

  // The sidebar is flush with the left edge, so the pointer's x is the width.
  const { dragging, start } = useDragResize((event) => setWidth(event.clientX));

  // Persist geometry once the drag settles rather than on every pointer move.
  useEffect(() => {
    if (dragging) return;
    persistSidebar(width, collapsed);
  }, [dragging, width, collapsed]);

  if (collapsed) {
    return (
      <div className="sidebar sidebar-collapsed">
        <div className="sidebar-rail">
          <button className="rail-toggle" onClick={() => setCollapsed(false)} title="Expand sidebar">
            <ChevronRight size={14} />
          </button>
          {NAV_ITEMS.map((item) => (
            <button
              key={item.id}
              className={`rail-item ${activeNav === item.id ? "rail-item-active" : ""}`}
              title={item.label}
              onClick={() => {
                setActiveNav(item.id);
                setCollapsed(false);
              }}
            >
              {item.icon}
            </button>
          ))}
        </div>
      </div>
    );
  }

  const active = NAV_ITEMS.find((n) => n.id === activeNav);

  /**
   * The narrowest width at which all four labels fit beside their icons.
   *
   * Measured against the longest of them, "Environments". Below this the nav
   * shows icons only rather than four clipped stubs.
   */
  const iconsOnly = width < NAV_LABEL_MIN_WIDTH;

  return (
    <div className="sidebar" style={{ width }}>
      <div className="sidebar-header">
        <span className="sidebar-title">{active?.label}</span>
        <button className="rail-toggle" onClick={() => setCollapsed(true)} title="Collapse sidebar">
          <ChevronLeft size={14} />
        </button>
      </div>

      {/* Four labels sharing a narrow panel would each be clipped to a stub —
          "Colle…", "Envir…" — which reads as broken. Below the width where
          they all fit, the labels go and the icons carry it, with the name in
          the tooltip and in the header above. */}
      <nav className={`sidebar-nav ${iconsOnly ? "sidebar-nav-icons" : ""}`}>
        {NAV_ITEMS.map((item) => (
          <button
            key={item.id}
            className={`nav-item ${activeNav === item.id ? "nav-item-active" : ""}`}
            onClick={() => setActiveNav(item.id)}
            title={item.label}
            aria-label={item.label}
            aria-current={activeNav === item.id ? "page" : undefined}
          >
            <span className="nav-icon">{item.icon}</span>
            {!iconsOnly && <span className="nav-label">{item.label}</span>}
          </button>
        ))}
      </nav>

      <div className="sidebar-body">
        {activeNav === "collections" && <CollectionTree />}
        {activeNav === "environments" && <EnvironmentPanel />}
        {activeNav === "history" && <HistoryPanel />}
        {NAV_PHASE[activeNav] && (
          <EmptyState
            icon={active?.icon}
            title={`No ${active?.label.toLowerCase()} yet`}
            description={NAV_PHASE[activeNav]}
            action={
              <Button size="sm" onClick={() => newTab()}>
                Open a request
              </Button>
            }
          />
        )}
      </div>

      <div
        className={`sidebar-resizer ${dragging ? "sidebar-resizer-active" : ""}`}
        onPointerDown={start}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
      />
    </div>
  );
}
