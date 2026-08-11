import { useEffect, useState } from "react";
import { History as HistoryIcon, Search, Trash2 } from "lucide-react";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import { EmptyState } from "../ui/EmptyState";
import { Button } from "../ui/Button";
import { useLibraryStore } from "../../store/libraryStore";
import { askWhereToSave, confirmAction } from "../../store/dialogStore";
import { useAppStore } from "../../store/appStore";
import { useRequestRunner } from "../../hooks/useRequestRunner";
import { notify } from "../../core/notify";
import { formatBytes, formatDuration } from "../../core/utils";
import type { HistoryEntry } from "../../core/storage";
import type { RequestSpec } from "../../core/types";
import { HTTP_METHODS, emptyAuth } from "../../core/types";

/** Rebuilds an editable request from a stored snapshot. */
function toRequestSpec(entry: HistoryEntry): RequestSpec {
  const snapshot = entry.snapshot;
  return {
    id: entry.id,
    name: snapshot.url || entry.url || "History request",
    method: snapshot.method ?? entry.method,
    url: snapshot.url || entry.url,
    params: snapshot.params ?? [],
    headers: snapshot.headers ?? [],
    body: snapshot.body ?? { type: "none", raw: "", form: [] },
    // History never stores credentials, so a replayed request starts with none.
    auth: emptyAuth(),
    timeoutMs: snapshot.settings?.timeoutMs ?? 30000,
    followRedirects: snapshot.settings?.followRedirects ?? true,
  };
}

function relativeDate(timestamp: number): string {
  const date = new Date(timestamp);
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();

  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return sameDay ? time : `${date.toLocaleDateString()} ${time}`;
}

function statusClass(entry: HistoryEntry): string {
  if (entry.status == null) return "history-status-error";
  if (entry.status < 300) return "history-status-ok";
  if (entry.status < 400) return "history-status-warn";
  return "history-status-error";
}

export function HistoryPanel() {
  const entries = useLibraryStore((s) => s.history);
  const loading = useLibraryStore((s) => s.historyLoading);
  const exhausted = useLibraryStore((s) => s.historyExhausted);
  const search = useLibraryStore((s) => s.historySearch);
  const method = useLibraryStore((s) => s.historyMethod);
  const setFilter = useLibraryStore((s) => s.setHistoryFilter);
  const loadHistory = useLibraryStore((s) => s.loadHistory);
  const removeEntry = useLibraryStore((s) => s.deleteHistoryEntry);
  const clear = useLibraryStore((s) => s.clearHistory);
  const saveNewRequest = useLibraryStore((s) => s.saveNewRequest);

  const openRequestSpec = useAppStore((s) => s.openRequestSpec);
  const { send } = useRequestRunner();

  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [draft, setDraft] = useState(search);

  // Debounced so typing does not fire a query per keystroke.
  useEffect(() => {
    if (draft === search) return;
    const timer = window.setTimeout(() => void setFilter({ search: draft }), 250);
    return () => window.clearTimeout(timer);
  }, [draft, search, setFilter]);

  const openEntry = (entry: HistoryEntry): string => {
    const tabId = openRequestSpec(toRequestSpec(entry));
    if (entry.snapshot.redacted) {
      notify("Credentials were not stored — re-enter them before sending.", "warning");
    }
    return tabId;
  };

  const repeat = (entry: HistoryEntry) => {
    const tabId = openEntry(entry);
    const tab = useAppStore.getState().tabs.find((t) => t.id === tabId);
    if (tab) void send(tabId, tab.request);
  };

  const saveToCollection = async (entry: HistoryEntry) => {
    const tabId = openEntry(entry);
    const target = await askWhereToSave({ initialName: entry.snapshot.url || entry.url });
    if (target) {
      await saveNewRequest(tabId, target.collectionId, target.folderId, target.name);
    }
  };

  const clearAll = async () => {
    const confirmed = await confirmAction({
      title: "Clear History?",
      message: "Every entry in this workspace will be removed.",
      confirmLabel: "Clear History",
    });
    if (confirmed) await clear();
  };

  if (entries.length === 0 && search === "" && method === "" && !loading) {
    return (
      <EmptyState
        icon={<HistoryIcon size={22} />}
        title="No request history yet"
        description="Requests you send are listed here automatically."
      />
    );
  }

  return (
    <div className="history">
      <div className="history-toolbar">
        <div className="tree-search">
          <Search size={12} />
          <input
            className="tree-search-input"
            value={draft}
            placeholder="Search URL"
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
          />
        </div>
        <select
          className="history-method"
          value={method}
          onChange={(e) => void setFilter({ method: e.target.value })}
          aria-label="Filter by method"
        >
          <option value="">All</option>
          {HTTP_METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <button className="tree-add" title="Clear history" onClick={() => void clearAll()}>
          <Trash2 size={13} />
        </button>
      </div>

      <div className="history-list">
        {entries.length === 0 && !loading && (
          <div className="tree-no-match">No entries match this filter.</div>
        )}

        {entries.map((entry) => (
          <div
            key={entry.id}
            className="history-item"
            onDoubleClick={() => openEntry(entry)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { id: "open", label: "Open", onClick: () => openEntry(entry) },
                  { id: "repeat", label: "Repeat", onClick: () => repeat(entry) },
                  {
                    id: "save",
                    label: "Save to Collection…",
                    onClick: () => void saveToCollection(entry),
                  },
                  { id: "d1", label: "", divider: true, onClick: () => {} },
                  {
                    id: "delete",
                    label: "Delete",
                    danger: true,
                    onClick: () => void removeEntry(entry.id),
                  },
                ],
              });
            }}
            title={entry.url}
          >
            <div className="history-line">
              <span className={`history-method-badge method-${entry.method.toLowerCase()}`}>
                {entry.method}
              </span>
              <span className="history-url">{entry.url}</span>
            </div>
            <div className="history-meta">
              <span className={statusClass(entry)}>
                {entry.status ?? (entry.errorKind ? "Failed" : "—")}
              </span>
              <span>{formatDuration(entry.durationMs)}</span>
              <span>{formatBytes(entry.responseSize)}</span>
              <span className="history-date">{relativeDate(entry.executedAt)}</span>
            </div>
          </div>
        ))}

        {!exhausted && entries.length > 0 && (
          <div className="history-more">
            <Button size="sm" loading={loading} onClick={() => void loadHistory()}>
              Load more
            </Button>
          </div>
        )}
      </div>

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />
      )}
    </div>
  );
}
