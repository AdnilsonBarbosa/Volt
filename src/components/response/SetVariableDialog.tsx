import { useState } from "react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { Checkbox } from "../ui/Checkbox";
import { useLibraryStore } from "../../store/libraryStore";
import { SESSION_TARGET } from "../../core/tests/types";

/** What a secret shows instead of its value, here as everywhere else. */
const MASK = "••••••••••";

export interface SetVariableRequest {
  /** JSON path the value came from, e.g. `$.access_token`. */
  path: string;
  /** The value itself. Held only for as long as this dialog is open. */
  value: string;
  /** Suggested name, taken from the last path segment. */
  suggestedName: string;
  secret: boolean;
}

/**
 * Names a value picked out of a response and says where to keep it.
 *
 * The value is shown so the user can confirm they grabbed the right field —
 * unless it is a secret, in which case it is masked here too. There is no point
 * having a credential store if the dialog that fills it prints the credential.
 */
export function SetVariableDialog({
  request,
  onCancel,
  onConfirm,
}: {
  request: SetVariableRequest;
  onCancel: () => void;
  onConfirm: (name: string, target: string, secret: boolean, alsoAddRule: boolean) => void;
}) {
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);

  const [name, setName] = useState(request.suggestedName);
  const [secret, setSecret] = useState(request.secret);
  const [target, setTarget] = useState(activeEnvironmentId ?? SESSION_TARGET);
  const [alsoAddRule, setAlsoAddRule] = useState(true);

  const trimmed = name.trim();
  const existing = environments
    .find((e) => e.id === target)
    ?.variables.some((v) => v.name === trimmed);

  return (
    <Modal
      title={secret ? "Set as secret variable" : "Set as variable"}
      onClose={onCancel}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            disabled={trimmed === ""}
            onClick={() => onConfirm(trimmed, target, secret, alsoAddRule)}
          >
            {existing ? "Update variable" : "Create variable"}
          </Button>
        </>
      }
    >
      <div className="field">
        <label className="field-label" htmlFor="setvar-name">
          Name
        </label>
        <input
          id="setvar-name"
          className="input"
          value={name}
          placeholder="token"
          onChange={(e) => setName(e.target.value)}
        />
        <p className="field-hint">
          Use it as <code>{`{{${trimmed || "name"}}}`}</code> in any request.
        </p>
      </div>

      <div className="field">
        <label className="field-label" htmlFor="setvar-target">
          Save to
        </label>
        <Select id="setvar-target" value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value={SESSION_TARGET}>This session only</option>
          {environments.map((environment) => (
            <option key={environment.id} value={environment.id}>
              {environment.name}
            </option>
          ))}
        </Select>
        <p className="field-hint">
          {target === SESSION_TARGET
            ? "Kept in memory until Volt closes. Nothing is written to disk."
            : existing
              ? "A variable with this name already exists there and will be updated, not duplicated."
              : "Saved into that environment."}
        </p>
      </div>

      <div className="field">
        <Checkbox checked={secret} label="Secret" onChange={setSecret} />
        <p className="field-hint">
          {secret
            ? "Stored in the system credential store, never in Volt's database, and shown masked."
            : "Stored as ordinary text and visible in the environment editor."}
        </p>
      </div>

      <div className="field">
        <Checkbox
          checked={alsoAddRule}
          label="Capture this on every send"
          onChange={setAlsoAddRule}
        />
        <p className="field-hint">
          Adds <code>{request.path}</code> to this request&rsquo;s Extract rules, so the value is
          refreshed each time it runs.
        </p>
      </div>

      <div className="field">
        <span className="field-label">Value</span>
        <pre className="setvar-value">{secret ? MASK : request.value}</pre>
      </div>
    </Modal>
  );
}
