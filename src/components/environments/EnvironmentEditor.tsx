import { useEffect, useMemo, useState } from "react";
import { Check, Eye, EyeOff, Lock, Minus, Plus, Trash2, Unlock, X } from "lucide-react";
import { nanoid } from "nanoid";
import { Button } from "../ui/Button";
import { SECRET_MASK, useLibraryStore } from "../../store/libraryStore";
import type { EnvironmentVariable } from "../../core/storage";

/**
 * Editing an environment, in the main area.
 *
 * The sidebar lists environments and switches between them; editing one is a
 * table of names and values, and a 240px column is the wrong place for that.
 * This is the same arrangement the collection runner uses: the panel takes the
 * main area for as long as the user is working in it.
 */

/** A row being edited. `secretDirty` marks a secret whose value was retyped. */
interface DraftRow extends EnvironmentVariable {
  secretDirty: boolean;
}

function blankRow(): DraftRow {
  return {
    id: nanoid(8),
    name: "",
    value: "",
    secret: false,
    enabled: true,
    sortOrder: 0,
    secretDirty: false,
  };
}

export function EnvironmentEditor({
  environmentId,
  embedded = false,
}: {
  environmentId: string;
  /** Drops the title bar, for showing inside another screen. */
  embedded?: boolean;
}) {
  const environments = useLibraryStore((s) => s.environments);
  const globals = useLibraryStore((s) => s.globals);
  const collectionLayers = useLibraryStore((s) => s.collectionVariables);
  const saveVariables = useLibraryStore((s) => s.saveEnvironmentVariables);
  const closeEditor = useLibraryStore((s) => s.closeEnvironmentEditor);

  // Layers are edited with the same table an environment is. They are kept out
  // of the environments list — nobody should be able to *select* the globals —
  // so they are looked up separately here.
  const environment = useMemo(() => {
    const found = environments.find((e) => e.id === environmentId);
    if (found) return found;
    if (globals?.id === environmentId) return globals;
    return Object.values(collectionLayers).find((layer) => layer.id === environmentId) ?? null;
  }, [environments, environmentId, globals, collectionLayers]);

  const [rows, setRows] = useState<DraftRow[]>([]);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);

  // No trailing blank row: an empty pair of fields sitting there permanently
  // reads as an unfinished form. Rows are added deliberately.
  useEffect(() => {
    if (!environment) return;
    setRows(environment.variables.map((v) => ({ ...v, secretDirty: false })));
    setRevealed({});
    setDirty(false);
  }, [environment?.id, environment?.updatedAt]);

  if (!environment) {
    return (
      <div className="enveditor">
        <p className="enveditor-gone">That environment is no longer available.</p>
      </div>
    );
  }

  const update = (id: string, patch: Partial<DraftRow>) => {
    setDirty(true);
    setRows((current) => current.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  };

  const addRow = () => {
    setDirty(true);
    setRows((current) => [...current, blankRow()]);
  };

  const removeRow = (id: string) => {
    setDirty(true);
    setRows((current) => current.filter((row) => row.id !== id));
  };

  const save = async () => {
    setBusy(true);
    try {
      const payload = rows
        .filter((row) => row.name.trim() !== "")
        .map((row, index) => ({ ...row, sortOrder: index }));
      if (await saveVariables(environment.id, payload)) setDirty(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="enveditor">
      {/* A div, not a header: the top bar is already the page banner, and a
          second one makes the landmark ambiguous. Dropped when embedded —
          the screen around it has already said what this is. */}
      <div className={`enveditor-head ${embedded ? "enveditor-head-embedded" : ""}`}>
        {!embedded && (
          <div className="enveditor-title">
            <span className="meta-label">
              {environments.some((e) => e.id === environmentId) ? "Environment" : "Always on"}
            </span>
            <h2 className="enveditor-name">{environment.name}</h2>
          </div>
        )}

        {/* Save stays whatever the surroundings: it is the only way out of an
            edit, and hiding the whole bar once took it with it. */}
        <div className="enveditor-actions">
          <Button size="sm" variant="primary" disabled={!dirty || busy} onClick={() => void save()}>
            Save
          </Button>
          {!embedded && (
            <button
              className="enveditor-close"
              onClick={closeEditor}
              title="Close"
              aria-label="Close environment editor"
            >
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="enveditor-empty">
          <p className="enveditor-empty-title">No variables yet</p>
          <p className="enveditor-empty-hint">
            A variable holds a value your requests share — a base URL, an id, a token.
          </p>
          <Button size="sm" onClick={addRow}>
            <Plus size={13} />
            Variable
          </Button>
        </div>
      ) : (
        <div className="enveditor-body">
          <table className="enveditor-table">
            <thead>
              <tr>
                <th className="envcol-flag" />
                <th>Name</th>
                <th>Value</th>
                <th className="envcol-actions" />
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                // A stored secret shows the mask until the user reveals or
                // retypes it; the real value never reaches this component.
                const masked = row.secret && !row.secretDirty && !revealed[row.id];

                return (
                  <tr key={row.id} className={row.enabled ? "" : "envrow-off"}>
                    <td className="envcol-flag">
                      <button
                        className={`env-flag ${row.enabled ? "env-flag-on" : ""}`}
                        title={row.enabled ? "In use" : "Not sent"}
                        aria-label="Enabled"
                        aria-pressed={row.enabled}
                        onClick={() => update(row.id, { enabled: !row.enabled })}
                      >
                        {row.enabled ? <Check size={12} /> : <Minus size={12} />}
                      </button>
                    </td>

                    <td>
                      <input
                        className="envcell"
                        value={row.name}
                        placeholder="variableName"
                        spellCheck={false}
                        autoComplete="off"
                        aria-label="Variable name"
                        onChange={(e) => update(row.id, { name: e.target.value })}
                      />
                    </td>

                    <td>
                      <div className="envcell-value">
                        <input
                          className="envcell"
                          value={masked ? SECRET_MASK : row.value}
                          placeholder={row.secret ? "Stored securely" : "value"}
                          spellCheck={false}
                          autoComplete="off"
                          aria-label="Value"
                          type={row.secret && !revealed[row.id] ? "password" : "text"}
                          onChange={(e) =>
                            update(row.id, {
                              value: e.target.value,
                              // Typing into a secret means a new value to store.
                              secretDirty: row.secret ? true : row.secretDirty,
                            })
                          }
                          onFocus={() => {
                            // Clear the mask so typing does not append to dots.
                            if (masked) update(row.id, { value: "", secretDirty: true });
                          }}
                        />
                        {row.secret && (
                          <button
                            className="env-flag"
                            title={revealed[row.id] ? "Hide" : "Show"}
                            aria-label={revealed[row.id] ? "Hide value" : "Show value"}
                            onClick={() =>
                              setRevealed((r) => ({ ...r, [row.id]: !r[row.id] }))
                            }
                          >
                            {revealed[row.id] ? <EyeOff size={12} /> : <Eye size={12} />}
                          </button>
                        )}
                      </div>
                    </td>

                    <td className="envcol-actions">
                      <button
                        className={`env-flag ${row.secret ? "env-flag-on" : ""}`}
                        title={row.secret ? "Stored as a secret" : "Store as a secret"}
                        aria-label="Secret"
                        aria-pressed={row.secret}
                        onClick={() =>
                          update(row.id, {
                            secret: !row.secret,
                            // Turning a plain value into a secret stores what is
                            // already typed; turning it off clears it.
                            secretDirty: true,
                            value: !row.secret ? row.value : "",
                          })
                        }
                      >
                        {row.secret ? <Lock size={12} /> : <Unlock size={12} />}
                      </button>
                      <button
                        className="env-flag env-flag-danger"
                        title="Remove"
                        aria-label={`Remove ${row.name || "variable"}`}
                        onClick={() => removeRow(row.id)}
                      >
                        <Trash2 size={12} />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <button className="enveditor-add" onClick={addRow}>
            <Plus size={13} />
            Variable
          </button>
        </div>
      )}
    </div>
  );
}
