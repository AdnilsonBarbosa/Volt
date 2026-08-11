import { useEffect, useState } from "react";
import { useAppStore } from "../../store/appStore";
import { useActiveWorkspace, useLibraryStore } from "../../store/libraryStore";
import { appInfo, isTauri } from "../../core/api";

export function StatusBar() {
  const tabs = useAppStore((s) => s.tabs);
  const workspace = useActiveWorkspace();
  const storageWarning = useLibraryStore((s) => s.storageWarning);
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    // The version is owned by Cargo.toml; reading it back avoids two sources
    // of truth drifting apart between releases.
    appInfo()
      .then((info) => setVersion(info.version))
      .catch(() => setVersion(null));
  }, []);

  const open = tabs.length;
  const running = tabs.filter((t) => t.running).length;
  const unsaved = tabs.filter((t) => t.dirty).length;

  return (
    <footer className="statusbar">
      <div className="status-left">
        <span>{workspace?.name ?? "…"}</span>
        {storageWarning && (
          <span className="status-warning" title={storageWarning}>
            Not saving
          </span>
        )}
      </div>
      <div className="status-right">
        {running > 0 && (
          <span className="status-running">
            <span className="status-dot" />
            {running} running
          </span>
        )}
        {unsaved > 0 && <span className="status-unsaved">{unsaved} unsaved</span>}
        <span>
          {open} tab{open === 1 ? "" : "s"}
        </span>
        {version && <span className="status-version">v{version}</span>}
      </div>
    </footer>
  );
}
