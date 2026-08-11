import { useEffect, useRef, useState } from "react";
import { Search, CornerDownLeft } from "lucide-react";
import { useAppStore } from "../../store/appStore";

interface SearchPaletteProps {
  onClose: () => void;
}

export function SearchPalette({ onClose }: SearchPaletteProps) {
  const tabs = useAppStore((s) => s.tabs);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const results = tabs
    .map((t) => ({
      id: t.id,
      name: t.request.name,
      method: t.request.method,
      url: t.request.url,
    }))
    .filter(
      (r) =>
        query.trim() === "" ||
        r.name.toLowerCase().includes(query.toLowerCase()) ||
        r.url.toLowerCase().includes(query.toLowerCase()) ||
        r.method.toLowerCase().includes(query.toLowerCase()),
    );

  useEffect(() => {
    setSelected(0);
  }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelected((s) => Math.min(results.length - 1, s + 1));
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelected((s) => Math.max(0, s - 1));
      }
      if (e.key === "Enter" && results[selected]) {
        setActiveTab(results[selected].id);
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [results, selected, onClose, setActiveTab]);

  return (
    <div className="palette-overlay" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()}>
        <div className="palette-input-row">
          <Search size={15} className="palette-icon" />
          <input
            ref={inputRef}
            className="palette-input"
            placeholder="Search requests…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="palette-results">
          {results.length === 0 && (
            <div className="palette-empty">No requests match your search.</div>
          )}
          {results.map((r, i) => (
            <button
              key={r.id}
              className={`palette-result ${i === selected ? "palette-result-selected" : ""}`}
              onMouseEnter={() => setSelected(i)}
              onClick={() => {
                setActiveTab(r.id);
                onClose();
              }}
            >
              <span className={`method-tab method-${r.method.toLowerCase()}`}>{r.method}</span>
              <span className="palette-name">{r.name}</span>
              <span className="palette-url">{r.url}</span>
              <CornerDownLeft size={12} className="palette-enter" />
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
