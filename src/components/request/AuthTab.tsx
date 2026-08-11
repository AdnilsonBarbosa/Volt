import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import type { ApiKeyLocation, AuthConfig, AuthType } from "../../core/types";
import { useLibraryStore } from "../../store/libraryStore";
import { VariableInput } from "../variables/VariableInput";
import { useVariableSources } from "../../hooks/useVariableSources";
import { lookupVariable, scanVariables } from "../../core/variables/scan";

const AUTH_TYPES: { id: AuthType; label: string }[] = [
  { id: "none", label: "No Auth" },
  { id: "basic", label: "Basic Auth" },
  { id: "bearer", label: "Bearer Token" },
  { id: "apikey", label: "API Key" },
];

interface AuthTabProps {
  auth: AuthConfig;
  onChange: (auth: AuthConfig) => void;
}

/**
 * Text input for a credential.
 *
 * Masked by default with a reveal toggle, so a token is not left on screen
 * during a screen share. Values that are variable references are shown plainly
 * — `{{token}}` is not itself a secret.
 */
function SecretInput({
  value,
  placeholder,
  onChange,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  const isReference = /^\s*\{\{[^}]+\}\}\s*$/.test(value);
  const hide = !revealed && !isReference && value !== "";

  return (
    <div className="auth-secret">
      {/* One element whichever way this goes: swapping between two would
          drop the caret the moment the first character makes it a secret. */}
      <VariableInput
        className="input field-control"
        type={hide ? "password" : "text"}
        value={value}
        placeholder={placeholder}
        ariaLabel={placeholder}
        onChange={onChange}
      />
      <button
        className="auth-reveal"
        title={revealed ? "Hide" : "Show"}
        aria-label={revealed ? "Hide value" : "Show value"}
        onClick={() => setRevealed((r) => !r)}
      >
        {revealed ? <EyeOff size={13} /> : <Eye size={13} />}
      </button>
    </div>
  );
}

export function AuthTab({ auth, onChange }: AuthTabProps) {
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);
  const hasEnvironment = activeEnvironmentId !== null && environments.length > 0;

  const patch = (fields: Partial<AuthConfig>) => onChange({ ...auth, ...fields });

  return (
    <div className="auth-tab">
      <div className="auth-type-row">
        <label className="field-label" htmlFor="auth-type">
          Type
        </label>
        <select
          id="auth-type"
          className="select"
          value={auth.type}
          onChange={(e) => patch({ type: e.target.value as AuthType })}
        >
          {AUTH_TYPES.map((type) => (
            <option key={type.id} value={type.id}>
              {type.label}
            </option>
          ))}
        </select>
      </div>

      {auth.type === "none" && (
        <p className="auth-hint">This request is sent without an Authorization header.</p>
      )}

      {auth.type === "basic" && (
        <div className="auth-fields">
          <label className="field">
            <span className="field-label">Username</span>
            <VariableInput
              className="input field-control"
              value={auth.username}
              placeholder="user"
              ariaLabel="Username"
              onChange={(username) => patch({ username })}
              />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <SecretInput
              value={auth.password}
              placeholder="password or {{password}}"
              onChange={(password) => patch({ password })}
            />
          </label>
        </div>
      )}

      {auth.type === "bearer" && (
        <div className="auth-fields">
          <label className="field">
            <span className="field-label">Token</span>
            <SecretInput
              value={auth.token}
              placeholder="token or {{token}}"
              onChange={(token) => patch({ token })}
            />
          </label>
          <p className="auth-hint">Sent as <code>Authorization: Bearer &lt;token&gt;</code>.</p>
        </div>
      )}

      {auth.type === "apikey" && (
        <div className="auth-fields">
          <label className="field">
            <span className="field-label">Key</span>
            <VariableInput
              className="input field-control"
              value={auth.apiKeyName}
              placeholder="X-API-Key"
              ariaLabel="API key name"
              onChange={(apiKeyName) => patch({ apiKeyName })}
              />
          </label>
          <label className="field">
            <span className="field-label">Value</span>
            <SecretInput
              value={auth.apiKeyValue}
              placeholder="value or {{apiKey}}"
              onChange={(apiKeyValue) => patch({ apiKeyValue })}
            />
          </label>
          <label className="field">
            <span className="field-label">Add to</span>
            <select
              className="select field-control"
              value={auth.apiKeyLocation}
              onChange={(e) => patch({ apiKeyLocation: e.target.value as ApiKeyLocation })}
            >
              <option value="header">Header</option>
              <option value="query">Query Params</option>
            </select>
          </label>
        </div>
      )}

      {auth.type !== "none" && (
        <div className="auth-footer">
          <ResolvedFrom auth={auth} />
          <p className="auth-note">
            Credentials typed here are kept in the system credential store, not in the Volt
            database.
            {!hasEnvironment && " Use {{variables}} to share one value across requests."}
          </p>
        </div>
      )}
    </div>
  );
}

/**
 * Where the credential in this tab actually comes from.
 *
 * A `{{variable}}` here is only useful if the reader can tell whether it
 * resolves, and from which environment — the same question the chips in the
 * URL answer, asked in the one place a value is deliberately hidden.
 */
function ResolvedFrom({ auth }: { auth: AuthConfig }) {
  const sources = useVariableSources();

  // The fields that can carry a credential, in the order they are shown.
  const text = [auth.password, auth.token, auth.apiKeyValue, auth.username, auth.apiKeyName]
    .filter((value) => value !== "")
    .join(" ");

  const names = scanVariables(text).map((span) => span.name);
  if (names.length === 0) return null;

  const missing = names.filter((name) => lookupVariable(name, sources).state === "unresolved");

  if (missing.length > 0) {
    return (
      <p className="auth-resolved auth-resolved-missing">
        {missing.length === 1
          ? `${missing[0]} is not defined in the active environment.`
          : `${missing.length} variables are not defined in the active environment.`}
      </p>
    );
  }

  const where = lookupVariable(names[0], sources);
  return (
    <p className="auth-resolved">
      Resolved from{" "}
      <strong>{where.captured ? "a captured value" : (where.environmentName ?? "the environment")}</strong>
    </p>
  );
}
