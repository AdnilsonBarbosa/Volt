import { useEffect, useRef, useState } from "react";
import { Columns2, Rows2 } from "lucide-react";
import { useAppStore, useActiveTab } from "../../store/appStore";
import { RequestTabs } from "../request/RequestTabs";
import { RequestEditor } from "../request/RequestEditor";
import { ResponseViewer } from "../response/ResponseViewer";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { useDragResize } from "../../hooks/useDragResize";
import { RunnerPanel } from "../runner/RunnerPanel";
import { useRunnerStore } from "../../store/runnerStore";
import { useLibraryStore } from "../../store/libraryStore";
import { EnvironmentEditor } from "../environments/EnvironmentEditor";
import { CollectionSettings } from "../collections/CollectionSettings";
import { GitScreen } from "../collections/GitScreen";
import { DEFAULT_SPLIT, SPLIT_RANGE, useSettingsStore } from "../../store/settingsStore";
import { SEND_EVENT } from "../../core/events";


export function MainArea() {
  const activeTab = useActiveTab();
  const newTab = useAppStore((s) => s.newTab);
  const runnerOpen = useRunnerStore((s) => s.open);
  const editingEnvironmentId = useLibraryStore((s) => s.editingEnvironmentId);
  const editingCollectionId = useLibraryStore((s) => s.editingCollectionId);
  const gitOpen = useLibraryStore((s) => s.gitOpen);
  const orientation = useSettingsStore((s) => s.splitOrientation);
  const setSetting = useSettingsStore((s) => s.set);

  const stored = useSettingsStore((s) => s.splitRatio);
  const containerRef = useRef<HTMLDivElement>(null);

  // Held locally while dragging so a pointer move does not write to storage on
  // every frame; committed to settings when the drag ends.
  const [live, setLive] = useState<number | null>(null);
  const split = live ?? stored;

  // Expanding is per-session, not a preference: it belongs to the response
  // being looked at right now.
  const [expanded, setExpanded] = useState(false);

  // Escape is what people press to get out of a full-screen view.
  useEffect(() => {
    if (!expanded) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expanded]);

  const vertical = orientation === "vertical";

  const { dragging, start } = useDragResize((event) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = vertical
      ? (event.clientX - rect.left) / rect.width
      : (event.clientY - rect.top) / rect.height;
    setLive(Math.min(SPLIT_RANGE.max, Math.max(SPLIT_RANGE.min, ratio)));
  });

  useEffect(() => {
    if (dragging || live === null) return;
    if (live !== stored) setSetting("splitRatio", live);
    setLive(null);
  }, [dragging, live, stored, setSetting]);

  // A run takes over the main area: its results are what the user is looking
  // at, and a half-visible request editor behind them helps nobody.
  if (runnerOpen) {
    return (
      <div className="main-area">
        <RequestTabs />
        <RunnerPanel />
      </div>
    );
  }

  // Editing an environment is a table of names and values; the sidebar is the
  // wrong width for that, so it takes the main area the same way a run does.
  if (editingEnvironmentId) {
    return (
      <div className="main-area">
        <RequestTabs />
        <EnvironmentEditor environmentId={editingEnvironmentId} />
      </div>
    );
  }

  // Git works on the folder every collection is written into, so it belongs
  // to the workspace rather than to any one collection.
  if (gitOpen) {
    return (
      <div className="main-area">
        <RequestTabs />
        <GitScreen />
      </div>
    );
  }

  // A collection's own settings take the main area for the same reason.
  if (editingCollectionId) {
    return (
      <div className="main-area">
        <RequestTabs />
        <CollectionSettings collectionId={editingCollectionId} />
      </div>
    );
  }

  if (!activeTab) {
    return (
      <div className="main-area">
        <RequestTabs />
        <div className="main-empty">
          <EmptyState
            title="Welcome to Fogo"
            description="A fast and light API client for developers. Open a new request to get started."
            action={
              <Button variant="primary" onClick={() => newTab()}>
                New Request
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  // A report is worth the whole screen: expanding hides the request rather
  // than opening a window, and Escape brings it back.
  if (expanded) {
    return (
      <div className="main-area">
        <RequestTabs />
        <div className="split-container">
          <div className="split-bottom">
            <ResponseViewer
              result={activeTab.response}
              running={activeTab.running}
              tests={activeTab.tests}
              onRetry={() => window.dispatchEvent(new CustomEvent(SEND_EVENT))}
              expanded
              onToggleExpand={() => setExpanded(false)}
            />
          </div>
        </div>
      </div>
    );
  }

  // The pane the divider precedes takes an explicit size; the other fills what
  // is left, so a resize never leaves a gap or overflows the container.
  const firstSize = `calc(${split * 100}% - 3px)`;

  return (
    <div className="main-area">
      <RequestTabs />

      <div
        className={`split-container ${vertical ? "split-vertical" : ""}`}
        ref={containerRef}
      >
        <div className="split-top" style={vertical ? { width: firstSize } : { height: firstSize }}>
          <RequestEditor />
        </div>

        <div
          className={`split-divider ${dragging ? "split-divider-active" : ""}`}
          onPointerDown={start}
          // Back to an even split, the way a window manager treats one.
          onDoubleClick={() => {
            setLive(null);
            setSetting("splitRatio", DEFAULT_SPLIT);
          }}
          role="separator"
          aria-orientation={vertical ? "vertical" : "horizontal"}
          aria-label="Resize request and response panels"
          title="Drag to resize · double-click to reset"
        >
          <span className="split-grip" />
        </div>

        <div className="split-bottom">
          <div className="split-layout-toggle">
            <button
              className={`layout-btn ${!vertical ? "layout-btn-active" : ""}`}
              title="Response below the request"
              aria-label="Stack request and response"
              aria-pressed={!vertical}
              onClick={() => setSetting("splitOrientation", "horizontal")}
            >
              <Rows2 size={13} />
            </button>
            <button
              className={`layout-btn ${vertical ? "layout-btn-active" : ""}`}
              title="Response beside the request"
              aria-label="Place request and response side by side"
              aria-pressed={vertical}
              onClick={() => setSetting("splitOrientation", "vertical")}
            >
              <Columns2 size={13} />
            </button>
          </div>

          <ResponseViewer
            result={activeTab.response}
            running={activeTab.running}
            tests={activeTab.tests}
            onRetry={() => window.dispatchEvent(new CustomEvent(SEND_EVENT))}
            expanded={false}
            onToggleExpand={() => setExpanded(true)}
          />
        </div>
      </div>
    </div>
  );
}
