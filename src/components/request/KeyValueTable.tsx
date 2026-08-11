import { useId } from "react";
import { Trash2, Plus, Copy, Paperclip, X } from "lucide-react";
import { createKeyValue } from "../../store/appStore";
import { fileName, isFileRow, type KeyValue, type RowKind } from "../../core/types";
import { chooseFile } from "../../core/files";
import { VariableInput } from "../variables/VariableInput";
import { Checkbox } from "../ui/Checkbox";

interface KeyValueTableProps {
  rows: KeyValue[];
  onChange: (rows: KeyValue[]) => void;
  showDescription?: boolean;
  placeholderKey?: string;
  placeholderValue?: string;
  autocomplete?: string[];
  /** Lets a row hold a file instead of text. Multipart forms only. */
  allowFiles?: boolean;
}

const isBlank = (row: KeyValue) =>
  row.key.trim() === "" && row.value.trim() === "" && (row.description ?? "").trim() === "";

export function KeyValueTable({
  rows,
  onChange,
  showDescription = false,
  placeholderKey = "Key",
  placeholderValue = "Value",
  autocomplete,
  allowFiles = false,
}: KeyValueTableProps) {
  // Unique per instance: two tables on screen must not share a datalist.
  const listId = useId();

  /**
   * Applies a patch and keeps exactly one trailing blank row, so typing in the
   * last row immediately opens the next one.
   */
  const update = (id: string, patch: Partial<KeyValue>) => {
    const next = rows.map((r) => (r.id === id ? { ...r, ...patch } : r));
    const last = next[next.length - 1];
    if (last && !isBlank(last)) next.push(createKeyValue());
    onChange(next);
  };

  const addRow = () => onChange([...rows, createKeyValue()]);

  const removeRow = (id: string) => {
    const next = rows.filter((r) => r.id !== id);
    if (next.length === 0) next.push(createKeyValue());
    onChange(next);
  };

  const duplicateRow = (id: string) => {
    const index = rows.findIndex((r) => r.id === id);
    if (index === -1) return;
    const source = rows[index];
    const clone = {
      ...createKeyValue(source.key, source.value, source.enabled),
      description: source.description,
      kind: source.kind,
    };
    const next = [...rows];
    next.splice(index + 1, 0, clone);
    onChange(next);
  };

  return (
    <div className="kvtable">
      <table className="kvtable-table">
        <thead>
          <tr>
            <th className="kv-col-check" />
            <th>Key</th>
            <th>Value</th>
            {showDescription && <th>Description</th>}
            <th className="kv-col-actions" />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id} className={row.enabled ? "" : "kv-row-disabled"}>
              <td className="kv-col-check">
                <Checkbox
                  checked={row.enabled}
                  onChange={(v) => update(row.id, { enabled: v })}
                />
              </td>
              <td>
                <VariableInput
                  className="kv-input"
                  value={row.key}
                  placeholder={placeholderKey}
                  ariaLabel={placeholderKey}
                  list={autocomplete ? listId : undefined}
                  onChange={(key) => update(row.id, { key })}
                />
              </td>
              <td>
                <div className="kv-value">
                  {allowFiles && (
                    <select
                      className="kv-kind"
                      aria-label="Row type"
                      value={row.kind ?? "text"}
                      onChange={(e) => {
                        const kind = e.target.value as RowKind;
                        // The value means something different per kind, so it
                        // is cleared rather than reinterpreted as a path.
                        update(row.id, { kind, value: "" });
                      }}
                    >
                      <option value="text">Text</option>
                      <option value="file">File</option>
                    </select>
                  )}

                  {allowFiles && isFileRow(row) ? (
                    <FileValue
                      path={row.value}
                      onPick={(path) => update(row.id, { value: path })}
                      onClear={() => update(row.id, { value: "" })}
                    />
                  ) : (
                    <VariableInput
                      className="kv-input"
                      value={row.value}
                      placeholder={placeholderValue}
                      ariaLabel={placeholderValue}
                      onChange={(value) => update(row.id, { value })}
                    />
                  )}
                </div>
              </td>
              {showDescription && (
                <td>
                  <input
                    className="kv-input kv-input-muted"
                    value={row.description ?? ""}
                    placeholder="Description"
                    onChange={(e) => update(row.id, { description: e.target.value })}
                    spellCheck={false}
                    autoComplete="off"
                  />
                </td>
              )}
              <td className="kv-col-actions">
                <button className="kv-action" title="Duplicate row" onClick={() => duplicateRow(row.id)}>
                  <Copy size={13} />
                </button>
                <button
                  className="kv-action kv-action-danger"
                  title="Remove row"
                  onClick={() => removeRow(row.id)}
                >
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      {autocomplete && (
        <datalist id={listId}>
          {autocomplete.map((h) => (
            <option key={h} value={h} />
          ))}
        </datalist>
      )}

      <button className="kv-add" onClick={addRow}>
        <Plus size={13} />
        Add row
      </button>
    </div>
  );
}

/**
 * The value cell for a file row.
 *
 * Shows the file name rather than the whole path — paths are long and the name
 * is what identifies the attachment — with the full path in the tooltip, since
 * that is what actually gets sent.
 */
function FileValue({
  path,
  onPick,
  onClear,
}: {
  path: string;
  onPick: (path: string) => void;
  onClear: () => void;
}) {
  const pick = async () => {
    const chosen = await chooseFile();
    if (chosen) onPick(chosen);
  };

  if (path === "") {
    return (
      <button className="kv-file kv-file-empty" onClick={() => void pick()}>
        <Paperclip size={12} />
        Choose file…
      </button>
    );
  }

  return (
    <span className="kv-file" title={path}>
      <button className="kv-file-name" onClick={() => void pick()}>
        <Paperclip size={12} />
        {fileName(path)}
      </button>
      <button className="kv-file-clear" title="Remove file" aria-label="Remove file" onClick={onClear}>
        <X size={11} />
      </button>
    </span>
  );
}
