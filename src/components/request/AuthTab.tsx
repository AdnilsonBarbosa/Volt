import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import type {
  ApiKeyLocation,
  AuthConfig,
  AuthType,
  OAuth2ClientAuth,
  OAuth2Config,
  OAuth2Grant,
} from "../../core/types";
import { emptyOAuth2 } from "../../core/types";
import { useLibraryStore } from "../../store/libraryStore";
import { VariableInput } from "../variables/VariableInput";
import { useVariableSources } from "../../hooks/useVariableSources";
import { lookupVariable, scanVariables } from "../../core/variables/scan";

const AUTH_TYPES: { id: AuthType; label: string }[] = [
  { id: "none", label: "No Auth" },
  { id: "basic", label: "Basic Auth" },
  { id: "bearer", label: "Bearer Token" },
  { id: "apikey", label: "API Key" },
  { id: "digest", label: "Digest Auth" },
  { id: "oauth2", label: "OAuth 2.0" },
];

/**
 * The grants Volt can complete on its own.
 *
 * The authorization code grant is deliberately absent: it needs a browser
 * round trip that is not built yet, and offering a grant that cannot finish
 * would be worse than not offering it.
 */
const GRANTS: { id: OAuth2Grant; label: string; note: string }[] = [
  {
    id: "client_credentials",
    label: "Client Credentials",
    note: "The client id and secret are the whole credential. For machine-to-machine APIs.",
  },
  {
    id: "password",
    label: "Password",
    note: "A username and password exchanged for a token. Deprecated by the spec, still common internally.",
  },
];

/** How each type reads in a sentence about the collection that defines it. */
const TYPE_NAMES: Record<AuthType, string> = {
  none: "No Auth",
  inherit: "Inherit from collection",
  basic: "Basic Auth",
  bearer: "Bearer Token",
  apikey: "API Key",
  digest: "Digest Auth",
  oauth2: "OAuth 2.0",
};

/** The collection a request takes its authorization from. */
export interface AuthParent {
  id: string;
  name: string;
  /** Its own auth, credential blanked — enough to say what would be sent. */
  auth: AuthConfig;
}

interface AuthTabProps {
  auth: AuthConfig;
  onChange: (auth: AuthConfig) => void;
  /**
   * Offers "Inherit from collection". Left off by the collection's own editor,
   * which has no parent of its own to follow.
   */
  allowInherit?: boolean;
  /** Null for a request that has not been saved into a collection yet. */
  parent?: AuthParent | null;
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

export function AuthTab({ auth, onChange, allowInherit = false, parent = null }: AuthTabProps) {
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);
  const hasEnvironment = activeEnvironmentId !== null && environments.length > 0;

  const patch = (fields: Partial<AuthConfig>) => onChange({ ...auth, ...fields });

  const types = allowInherit
    ? [{ id: "inherit" as AuthType, label: TYPE_NAMES.inherit }, ...AUTH_TYPES]
    : AUTH_TYPES;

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
          {types.map((type) => (
            <option key={type.id} value={type.id}>
              {type.label}
            </option>
          ))}
        </select>
      </div>

      {auth.type === "inherit" && <InheritedFrom parent={parent} />}

      {auth.type === "none" && (
        <p className="auth-hint">This request is sent without an Authorization header.</p>
      )}

      {(auth.type === "basic" || auth.type === "digest") && (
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
          {auth.type === "digest" && (
            <p className="auth-hint">
              The password is never sent. Volt asks the server for a challenge, answers it with a
              hash, and sends the request again — so a Digest request always costs two round trips.
              MD5, SHA-256 and SHA-512-256 are supported, with <code>qop=auth</code>.
            </p>
          )}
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

      {auth.type === "oauth2" && (
        <OAuth2Fields
          config={auth.oauth2 ?? emptyOAuth2()}
          username={auth.username}
          password={auth.password}
          onChange={(oauth2) => patch({ oauth2 })}
          onUsername={(username) => patch({ username })}
          onPassword={(password) => patch({ password })}
        />
      )}

      {auth.type !== "none" && auth.type !== "inherit" && (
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
 * The OAuth 2.0 form.
 *
 * Everything here describes *how to get* a token. The token itself is fetched
 * in Rust, cached there for the session and turned into a header there — it
 * never reaches this window, which is why there is no field showing it and no
 * button to copy it.
 */
function OAuth2Fields({
  config,
  username,
  password,
  onChange,
  onUsername,
  onPassword,
}: {
  config: OAuth2Config;
  username: string;
  password: string;
  onChange: (config: OAuth2Config) => void;
  onUsername: (value: string) => void;
  onPassword: (value: string) => void;
}) {
  const patch = (fields: Partial<OAuth2Config>) => onChange({ ...config, ...fields });
  const grant = GRANTS.find((g) => g.id === config.grant) ?? GRANTS[0];

  return (
    <div className="auth-fields">
      <label className="field">
        <span className="field-label">Grant type</span>
        <select
          className="select field-control"
          value={config.grant}
          aria-label="Grant type"
          onChange={(e) => patch({ grant: e.target.value as OAuth2Grant })}
        >
          {GRANTS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <p className="auth-hint">{grant.note}</p>

      <label className="field">
        <span className="field-label">Token URL</span>
        <VariableInput
          className="input field-control"
          value={config.tokenUrl}
          placeholder="https://auth.example.com/oauth/token"
          ariaLabel="Token URL"
          onChange={(tokenUrl) => patch({ tokenUrl })}
        />
      </label>

      <label className="field">
        <span className="field-label">Client ID</span>
        <VariableInput
          className="input field-control"
          value={config.clientId}
          placeholder="client id"
          ariaLabel="Client ID"
          onChange={(clientId) => patch({ clientId })}
        />
      </label>

      <label className="field">
        <span className="field-label">Client Secret</span>
        <SecretInput
          value={config.clientSecret}
          placeholder="secret or {{clientSecret}}"
          onChange={(clientSecret) => patch({ clientSecret })}
        />
      </label>

      {config.grant === "password" && (
        <>
          <label className="field">
            <span className="field-label">Username</span>
            <VariableInput
              className="input field-control"
              value={username}
              placeholder="user"
              ariaLabel="Resource owner username"
              onChange={onUsername}
            />
          </label>
          <label className="field">
            <span className="field-label">Password</span>
            <SecretInput
              value={password}
              placeholder="password or {{password}}"
              onChange={onPassword}
            />
          </label>
        </>
      )}

      <label className="field">
        <span className="field-label">Scope</span>
        <VariableInput
          className="input field-control"
          value={config.scope}
          placeholder="read:users write:users"
          ariaLabel="Scope"
          onChange={(scope) => patch({ scope })}
        />
      </label>

      <label className="field">
        <span className="field-label">Audience</span>
        <VariableInput
          className="input field-control"
          value={config.audience}
          placeholder="https://api.example.com (Auth0 and others)"
          ariaLabel="Audience"
          onChange={(audience) => patch({ audience })}
        />
      </label>

      <label className="field">
        <span className="field-label">Send client credentials</span>
        <select
          className="select field-control"
          value={config.clientAuth}
          aria-label="Send client credentials"
          onChange={(e) => patch({ clientAuth: e.target.value as OAuth2ClientAuth })}
        >
          <option value="body">In the request body</option>
          <option value="basic">As a Basic auth header</option>
        </select>
      </label>

      <p className="auth-hint">
        The token is fetched by Volt, kept in memory for this session and refreshed when it expires.
        It is never written to the database and never sent to this window. A server that rejects it
        with 401 causes the next send to fetch a fresh one.
      </p>
    </div>
  );
}

/**
 * What an inherited authorization actually resolves to.
 *
 * The whole point of inheriting is that the token is not here, so this has to
 * say where it *is* — and, when the collection defines nothing, offer the way
 * to set it. Otherwise a request reading "Inherit" and sending no Authorization
 * header looks like a bug rather than an empty parent.
 */
function InheritedFrom({ parent }: { parent: AuthParent | null }) {
  const openSettings = useLibraryStore((s) => s.openCollectionSettings);

  if (!parent) {
    return (
      <p className="auth-hint">
        This request has not been saved into a collection yet, so there is nothing to inherit from.
        Nothing is sent.
      </p>
    );
  }

  const defined = parent.auth.type !== "none" && parent.auth.type !== "inherit";

  return (
    <div className="auth-inherit">
      <p className="auth-hint">
        {defined ? (
          <>
            Uses the <strong>{TYPE_NAMES[parent.auth.type]}</strong> set on{" "}
            <strong>{parent.name}</strong>. Every request in it that inherits sends the same
            credential.
          </>
        ) : (
          <>
            <strong>{parent.name}</strong> does not define any authorization yet, so nothing is
            sent. Set the token there once and every request in the collection can use it.
          </>
        )}
      </p>
      <button className="auth-inherit-link" onClick={() => openSettings(parent.id)}>
        {defined ? `Edit it on ${parent.name}` : `Set it on ${parent.name}`}
      </button>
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
