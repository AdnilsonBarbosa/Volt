import { useCallback, useEffect, useState } from "react";
import { ToastProvider } from "./components/ui/Toast";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { TopBar } from "./components/layout/TopBar";
import { Sidebar } from "./components/layout/Sidebar";
import { MainArea } from "./components/layout/MainArea";
import { StatusBar } from "./components/layout/StatusBar";
import { DialogHost } from "./components/dialogs/DialogHost";
import { ImportDropOverlay } from "./components/dialogs/ImportDropOverlay";
import { SmartImport } from "./components/dialogs/SmartImport";
import { Settings } from "./components/settings/Settings";
import { SearchPalette } from "./components/search/SearchPalette";
import { useAppStore } from "./store/appStore";
import { useLibraryStore, persistOpenTabs } from "./store/libraryStore";
import { closeTabSafely, saveActiveTab, saveTabAs } from "./store/requestActions";
import { SEND_EVENT } from "./core/events";
import { isTauri } from "./core/api";
import { useFileDrop } from "./hooks/useFileDrop";
// Order matters: tokens define the vocabulary, base sets the document, ui the
// shared controls, then the screens that use them.
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/ui.css";
import "./styles/shell.css";
import "./styles/tree.css";
import "./styles/request.css";
import "./styles/split.css";
import "./styles/response.css";
import "./styles/preview.css";
import "./styles/environments.css";
import "./styles/dialogs.css";
import "./styles/app.css";
import "./styles/library.css";

function AppInner() {
  const newTab = useAppStore((s) => s.newTab);
  const [searchOpen, setSearchOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importFiles, setImportFiles] = useState<File[] | undefined>();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const openImport = useCallback(() => {
    setImportFiles(undefined);
    setImportOpen(true);
  }, []);

  const onDroppedFiles = useCallback((files: File[]) => {
    setSearchOpen(false);
    setSettingsOpen(false);
    setImportFiles(files);
    setImportOpen(true);
  }, []);

  // The dialog handles its own drop target; the window-wide overlay is only
  // for everywhere else, so a collection file never has to go looking for Import.
  const dropping = useFileDrop(onDroppedFiles, !importOpen);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;

      if (mod && e.key === "Enter") {
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(SEND_EVENT));
        return;
      }
      if (e.key === "F5") {
        // The webview would otherwise reload the whole app.
        e.preventDefault();
        window.dispatchEvent(new CustomEvent(SEND_EVENT));
        return;
      }
      if (!mod) return;

      switch (e.key.toLowerCase()) {
        case "n":
          e.preventDefault();
          newTab();
          break;
        case "s": {
          e.preventDefault();
          const activeTabId = useAppStore.getState().activeTabId;
          if (!activeTabId) break;
          void (e.shiftKey ? saveTabAs(activeTabId) : saveActiveTab());
          break;
        }
        case "k":
          e.preventDefault();
          setSearchOpen((v) => !v);
          break;
        case ",":
          // The conventional shortcut for preferences.
          e.preventDefault();
          setSettingsOpen((v) => !v);
          break;
        case "w": {
          e.preventDefault();
          const activeTabId = useAppStore.getState().activeTabId;
          if (activeTabId) void closeTabSafely(activeTabId);
          break;
        }
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [newTab]);

  return (
    <div className="app-shell">
      <TopBar
        onOpenSearch={() => setSearchOpen(true)}
        onOpenImport={openImport}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <div className="app-body">
        <Sidebar />
        <MainArea />
      </div>
      <StatusBar />
      {searchOpen && <SearchPalette onClose={() => setSearchOpen(false)} />}
      {settingsOpen && <Settings onClose={() => setSettingsOpen(false)} />}
      {importOpen && (
        <SmartImport
          initialFiles={importFiles}
          onClose={() => {
            setImportOpen(false);
            setImportFiles(undefined);
          }}
        />
      )}
      <ImportDropOverlay visible={dropping} />
      <DialogHost />
    </div>
  );
}

export default function App() {
  const init = useLibraryStore((s) => s.init);

  useEffect(() => {
    // Nothing may fail silently (§19): anything that escapes React still lands
    // in the console for developer builds.
    const onError = (e: ErrorEvent) => console.error("Uncaught error", e.error ?? e.message);
    const onRejection = (e: PromiseRejectionEvent) => console.error("Unhandled rejection", e.reason);

    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    return () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
    };
  }, []);

  useEffect(() => {
    if (isTauri()) void init();
  }, [init]);

  // Remember which tabs were open, so the next launch can restore them.
  useEffect(() => {
    if (!isTauri()) return;
    return useAppStore.subscribe((state, previous) => {
      if (state.tabs !== previous.tabs || state.activeTabId !== previous.activeTabId) {
        persistOpenTabs();
      }
    });
  }, []);

  return (
    <ErrorBoundary>
      <ToastProvider>
        <AppInner />
      </ToastProvider>
    </ErrorBoundary>
  );
}
