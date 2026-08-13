import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Lock } from "lucide-react";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { useLibraryStore } from "../../store/libraryStore";
import { useRuntimeStore } from "../../store/runtimeStore";
import { lookupVariable } from "../../core/variables/scan";
import { useVariableSources } from "../../hooks/useVariableSources";
import { notify } from "../../core/notify";

/**
 * The small editor that opens when a variable is clicked.
 *
 * Deliberately not a dialog: changing a value should not take the user out of
 * the request they are writing. It floats next to the variable, saves to
 * whichever layer is chosen, and closes.
 *
 * Every layer is a destination, not only the environments. Offering just the
 * environments made defining a variable mean creating or selecting one first —
 * which is the thing the layers exist to avoid.
 */

export interface PopoverAnchor {
  name: string;
  /** Where the variable is on screen, so the panel can sit under it. */
  rect: { left: number; top: number; bottom: number };
}

const PANEL_WIDTH = 280;
const GAP = 6;

export function VariablePopover({
  anchor,
  onClose,
}: {
  anchor: PopoverAnchor;
  onClose: () => void;
}) {
  const environments = useLibraryStore((s) => s.environments);
  const activeId = useLibraryStore((s) => s.activeEnvironmentId);
  const saveVariables = useLibraryStore((s) => s.saveEnvironmentVariables);
  const createEnvironment = useLibraryStore((s) => s.createEnvironment);
  const selectEnvironment = useLibraryStore((s) => s.selectEnvironment);
  const forget = useRuntimeStore((s) => s.remove);

  const sources = useVariableSources();
  const lookup = lookupVariable(anchor.name, sources);

  // A secret's value is never in the frontend, so editing one starts blank
  // rather than showing a mask that would be saved back as the value.
  const [value, setValue] = useState(
    lookup.variable && !lookup.variable.secret ? lookup.variable.value : "",
  );
  const [secret, setSecret] = useState(lookup.variable?.secret ?? false);
  const [busy, setBusy] = useState(false);

  // Everywhere this could be saved, most specific first. A collection's own
  // variables are the usual answer for a `baseUrl`, so they lead.
  const targets = useMemo(() => {
    const list: { id: string; label: string }[] = [];
    if (sources.collection) list.push({ id: sources.collection.id, label: "This collection" });
    for (const environment of environments) {
      list.push({ id: environment.id, label: environment.name });
    }
    if (sources.globals) list.push({ id: sources.globals.id, label: "Globals (everywhere)" });
    return list;
  }, [sources.collection, sources.globals, environments]);

  // Where the value is now, so editing an existing one does not silently move
  // it to a different layer and leave the old one shadowing the new.
  const owner = useMemo(() => {
    for (const layer of [sources.environment, sources.collection, sources.globals]) {
      if (layer?.variables.some((v) => v.name === anchor.name)) return layer.id;
    }
    return null;
  }, [sources.environment, sources.collection, sources.globals, anchor.name]);

  const preferred =
    owner ?? sources.collection?.id ?? activeId ?? sources.globals?.id ?? environments[0]?.id ?? "";

  const [targetId, setTargetId] = useState(preferred);

  // The layers load on demand, so the list can fill in after this opened.
  useEffect(() => {
    if (!targets.some((t) => t.id === targetId)) setTargetId(preferred);
  }, [targets, targetId, preferred]);

  const panelRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  // Escape closes; a click anywhere else closes. Both are what a popover has
  // to do to not feel like a trap.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onClose();
    };

    window.addEventListener("keydown", onKeyDown, true);
    // Deferred: the click that opened this must not immediately close it.
    const timer = window.setTimeout(
      () => window.addEventListener("pointerdown", onPointerDown, true),
      0,
    );

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.clearTimeout(timer);
    };
  }, [onClose]);

  const isCaptured = lookup.captured !== null;
  const exists = lookup.variable !== null;

  const save = async () => {
    setBusy(true);
    try {
      // Somewhere to put it: the chosen layer, or a new environment when the
      // workspace has nothing at all — which now only happens before the
      // globals have been read.
      const layers = [sources.collection, sources.globals, ...environments];
      let target = layers.find((layer) => layer?.id === targetId) ?? null;
      if (!target) {
        const created = await createEnvironment("Local");
        if (!created) return;
        target = created;
        selectEnvironment(created.id);
      }

      const rows = target.variables.map((row, index) => ({
        ...row,
        sortOrder: index,
        // Untouched secrets keep whatever the vault already holds.
        secretDirty: false,
      }));

      const existing = rows.find((row) => row.name === anchor.name);
      if (existing) {
        existing.value = value;
        existing.secret = secret;
        existing.secretDirty = secret;
      } else {
        rows.push({
          id: `new-${anchor.name}`,
          name: anchor.name,
          value,
          secret,
          enabled: true,
          sortOrder: rows.length,
          secretDirty: secret,
        });
      }

      if (await saveVariables(target.id, rows)) {
        notify(exists ? `Updated ${anchor.name}` : `Created ${anchor.name}`, "success");
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  // Keep the panel on screen when the variable sits near the right edge.
  const left = Math.max(
    8,
    Math.min(anchor.rect.left, window.innerWidth - PANEL_WIDTH - 8),
  );
  const spaceBelow = window.innerHeight - anchor.rect.bottom;
  const above = spaceBelow < 220;

  const style: React.CSSProperties = above
    ? { left, bottom: window.innerHeight - anchor.rect.top + GAP }
    : { left, top: anchor.rect.bottom + GAP };

  return createPortal(
    <div
      className="varpop"
      style={{ ...style, width: PANEL_WIDTH }}
      ref={panelRef}
      role="dialog"
      aria-label={`Variable ${anchor.name}`}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !busy) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div className="varpop-head">
        <span className="varpop-name">{anchor.name}</span>
        {!exists && !isCaptured && <span className="varpop-badge">Not found</span>}
        {isCaptured && <span className="varpop-badge varpop-badge-info">Captured</span>}
      </div>

      {isCaptured ? (
        <>
          <p className="varpop-note">
            This value came from a response and lasts until Volt closes. Running that request
            again replaces it.
          </p>
          <div className="varpop-readonly">
            {lookup.captured?.secret ? "••••••••••" : lookup.captured?.value || "(empty)"}
          </div>
          <div className="varpop-actions">
            <Button size="sm" onClick={onClose}>
              Close
            </Button>
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                forget(anchor.name);
                onClose();
              }}
            >
              Forget
            </Button>
          </div>
        </>
      ) : (
        <>
          <label className="varpop-field">
            <span className="varpop-label">Value</span>
            <input
              ref={inputRef}
              className="input"
              value={value}
              placeholder={
                secret && exists ? "Enter a new secret value" : `Value for ${anchor.name}`
              }
              spellCheck={false}
              disabled={busy}
              onChange={(e) => setValue(e.target.value)}
            />
          </label>

          <label className="varpop-field">
            <span className="varpop-label">Save in</span>
            <select
              className="select"
              value={targetId}
              disabled={busy}
              onChange={(e) => setTargetId(e.target.value)}
            >
              {targets.length === 0 && <option value="">Create “Local”</option>}
              {targets.map((target) => (
                <option key={target.id} value={target.id}>
                  {target.label}
                </option>
              ))}
            </select>
          </label>

          {targetId === sources.collection?.id && (
            <p className="varpop-note">
              On for this collection&rsquo;s requests, whichever environment is selected — and
              whether or not one is.
            </p>
          )}

          <div className="varpop-secret">
            <Checkbox checked={secret} onChange={setSecret} label="Secret" />
            {secret && <Lock size={11} className="varpop-lock" />}
          </div>
          {secret && (
            <p className="varpop-note">
              Kept in the system credential store, never in the Volt database, and never shown
              again.
            </p>
          )}

          <div className="varpop-actions">
            <Button size="sm" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" onClick={() => void save()} disabled={busy}>
              {exists ? "Save" : "Create variable"}
            </Button>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
