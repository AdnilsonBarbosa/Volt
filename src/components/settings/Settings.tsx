import { useEffect, useState } from "react";
import { Check, ExternalLink, X } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import {
  EDITOR_FONT_SIZE_RANGE,
  FONT_SIZE_RANGE,
  useSettingsStore,
  type ThemeChoice,
} from "../../store/settingsStore";
import { useLibraryStore } from "../../store/libraryStore";
import {
  CAPABILITIES,
  GROUP_ORDER,
  PLAN_LABELS,
  capabilitiesInGroup,
  whyNot,
} from "../../core/capabilities";
import { appInfo, isTauri, type AppInfo } from "../../core/api";
import {
  clearCookies,
  listCookies,
  type CookieRecord,
  type NetworkConfig,
} from "../../core/network";
import { chooseFolder } from "../../core/files";
import { confirmAction } from "../../store/dialogStore";
import { notify } from "../../core/notify";

const SECTIONS = [
  "General",
  "Appearance",
  "Network",
  "Editor",
  "Privacy",
  "Data",
  "Updates",
  "About",
] as const;

type Section = (typeof SECTIONS)[number];

export function Settings({ onClose }: { onClose: () => void }) {
  const [section, setSection] = useState<Section>("General");

  return (
    <Modal title="Settings" size="wide" onClose={onClose}>
      <div className="settings">
        <nav className="settings-nav">
          {SECTIONS.map((name) => (
            <button
              key={name}
              className={`settings-nav-item ${section === name ? "settings-nav-active" : ""}`}
              onClick={() => setSection(name)}
            >
              {name}
            </button>
          ))}
        </nav>

        <div className="settings-body">
          {section === "General" && <GeneralSection />}
          {section === "Appearance" && <AppearanceSection />}
          {section === "Network" && <NetworkSection />}
          {section === "Editor" && <EditorSection />}
          {section === "Privacy" && <PrivacySection />}
          {section === "Data" && <DataSection />}
          {section === "Updates" && <UpdatesSection />}
          {section === "About" && <AboutSection />}
        </div>
      </div>
    </Modal>
  );
}

/** A labelled control with an explanation underneath. */
function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="settings-field">
      <div className="settings-field-head">
        <span className="settings-field-label">{label}</span>
        {children}
      </div>
      {hint && <p className="settings-field-hint">{hint}</p>}
    </div>
  );
}

function GeneralSection() {
  const workspaces = useLibraryStore((s) => s.workspaces);
  const activeWorkspaceId = useLibraryStore((s) => s.activeWorkspaceId);
  const selectWorkspace = useLibraryStore((s) => s.selectWorkspace);
  const reset = useSettingsStore((s) => s.reset);

  return (
    <section className="settings-section">
      <h2>General</h2>

      <Field
        label="Workspace opened at startup"
        hint="The last workspace you used is remembered automatically."
      >
        <select
          className="select"
          value={activeWorkspaceId ?? ""}
          onChange={(e) => void selectWorkspace(e.target.value)}
        >
          {workspaces.map((workspace) => (
            <option key={workspace.id} value={workspace.id}>
              {workspace.name}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Restore preferences" hint="Puts every setting back to its default.">
        <Button
          size="sm"
          onClick={async () => {
            const confirmed = await confirmAction({
              title: "Reset settings?",
              message: "Every preference goes back to its default.",
              detail: "Your collections, environments and history are not affected.",
              confirmLabel: "Reset settings",
              danger: false,
            });
            if (confirmed) {
              reset();
              notify("Settings reset", "success");
            }
          }}
        >
          Reset
        </Button>
      </Field>
    </section>
  );
}

function AppearanceSection() {
  const theme = useSettingsStore((s) => s.theme);
  const fontSize = useSettingsStore((s) => s.fontSize);
  const set = useSettingsStore((s) => s.set);

  const themes: { id: ThemeChoice; label: string }[] = [
    { id: "dark", label: "Dark" },
    { id: "light", label: "Light" },
    { id: "system", label: "System" },
  ];

  return (
    <section className="settings-section">
      <h2>Appearance</h2>

      <Field label="Theme" hint="System follows your Windows setting and changes with it.">
        <div className="settings-segment">
          {themes.map((option) => (
            <button
              key={option.id}
              className={`settings-segment-btn ${theme === option.id ? "settings-segment-active" : ""}`}
              onClick={() => set("theme", option.id)}
            >
              {theme === option.id && <Check size={11} />}
              {option.label}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Interface size" hint={`${fontSize}px. Affects menus, tabs and tables.`}>
        <input
          type="range"
          className="settings-range"
          min={FONT_SIZE_RANGE.min}
          max={FONT_SIZE_RANGE.max}
          step={1}
          value={fontSize}
          onChange={(e) => set("fontSize", Number(e.target.value))}
          aria-label="Interface size"
        />
      </Field>
    </section>
  );
}

/**
 * A number field that stays usable while it is being edited.
 *
 * Clamping on every keystroke fights the user: clearing the box and typing
 * "12" turns the momentary empty value into the minimum, which then sits in
 * front of what they type. The text is kept as typed and only committed —
 * clamped — when the field settles.
 */
function NumberField({
  value,
  min,
  max,
  label,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  // Follow the stored value unless the user is mid-edit.
  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const commit = () => {
    const parsed = Number(draft);
    const next = Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : value;
    setDraft(String(next));
    onCommit(next);
  };

  return (
    <input
      className="input settings-number"
      type="number"
      min={min}
      max={max}
      value={draft}
      aria-label={label}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        }
      }}
    />
  );
}

/** A one-line text setting. Commits as it is typed; the caller decides when to apply. */
function TextField({
  value,
  label,
  placeholder,
  type = "text",
  onChange,
}: {
  value: string;
  label: string;
  placeholder?: string;
  type?: "text" | "password";
  onChange: (value: string) => void;
}) {
  return (
    <input
      className="input settings-text"
      type={type}
      value={value}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      autoComplete="off"
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

function NetworkSection() {
  const defaultTimeoutMs = useSettingsStore((s) => s.defaultTimeoutMs);
  const followRedirects = useSettingsStore((s) => s.followRedirects);
  const network = useSettingsStore((s) => s.network);
  const hasProxyPassword = useSettingsStore((s) => s.hasProxyPassword);
  const applyNetwork = useSettingsStore((s) => s.applyNetwork);
  const set = useSettingsStore((s) => s.set);

  // The form is edited freely and applied on request: rebuilding the HTTP
  // client on every keystroke of a proxy address would fail on almost all of
  // them, and the failures are the useful part.
  const [draft, setDraft] = useState<NetworkConfig>(network);
  const [error, setError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => setDraft(network), [network]);

  const patchProxy = (fields: Partial<NetworkConfig["proxy"]>) =>
    setDraft((d) => ({ ...d, proxy: { ...d.proxy, ...fields } }));
  const patchTls = (fields: Partial<NetworkConfig["tls"]>) =>
    setDraft((d) => ({ ...d, tls: { ...d.tls, ...fields } }));

  const apply = async () => {
    setApplying(true);
    const message = await applyNetwork(draft);
    setApplying(false);
    setError(message);
    if (message === null) notify("Network settings applied", "success");
  };

  const changed = JSON.stringify(draft) !== JSON.stringify(network);

  return (
    <section className="settings-section">
      <h2>Network</h2>

      <Field
        label="Request timeout"
        hint="Applied to new requests. Existing saved requests keep their own value."
      >
        <div className="settings-inline">
          <NumberField
            value={Math.round(defaultTimeoutMs / 1000)}
            min={1}
            max={600}
            label="Request timeout in seconds"
            onCommit={(seconds) => set("defaultTimeoutMs", seconds * 1000)}
          />
          <span className="settings-unit">seconds</span>
        </div>
      </Field>

      <Field label="Follow redirects" hint="New requests follow 3xx responses to their target.">
        <Checkbox
          ariaLabel="Follow redirects"
          checked={followRedirects}
          onChange={(v) => set("followRedirects", v)}
        />
      </Field>

      <h3 className="settings-subheading">Proxy</h3>

      <Field
        label="Use a proxy"
        hint="When off, Fogo connects directly — a proxy set in your shell's environment is ignored."
      >
        <Checkbox
          ariaLabel="Use a proxy"
          checked={draft.proxy.enabled}
          onChange={(enabled) => patchProxy({ enabled })}
        />
      </Field>

      {draft.proxy.enabled && (
        <>
          <Field label="Address" hint="For example proxy.corp:3128, or http://proxy.corp:3128.">
            <TextField
              value={draft.proxy.url}
              label="Proxy address"
              placeholder="proxy.corp:3128"
              onChange={(url) => patchProxy({ url })}
            />
          </Field>

          <Field label="Username" hint="Leave both empty for a proxy that needs no sign-in.">
            <TextField
              value={draft.proxy.username}
              label="Proxy username"
              onChange={(username) => patchProxy({ username })}
            />
          </Field>

          <Field
            label="Password"
            hint={
              hasProxyPassword && !draft.proxy.passwordDirty
                ? "A password is stored in the system credential store. Type a new one to replace it."
                : "Kept in the system credential store, never in the Fogo database."
            }
          >
            <TextField
              value={draft.proxy.passwordDirty ? draft.proxy.password : ""}
              label="Proxy password"
              type="password"
              placeholder={hasProxyPassword && !draft.proxy.passwordDirty ? "••••••••" : ""}
              onChange={(password) => patchProxy({ password, passwordDirty: true })}
            />
          </Field>

          <Field
            label="Bypass for"
            hint="Comma separated. localhost and 127.0.0.1 always bypass the proxy."
          >
            <TextField
              value={draft.proxy.bypass}
              label="Proxy bypass list"
              placeholder="*.internal, build-server"
              onChange={(bypass) => patchProxy({ bypass })}
            />
          </Field>
        </>
      )}

      <h3 className="settings-subheading">Certificates</h3>

      <p className="settings-note">
        Fogo uses the system trust store, so certificates installed on this machine — including a
        corporate CA — are already trusted. The fields below add to that.
      </p>

      <Field
        label="Client certificate"
        hint="PEM. If the file holds the private key too, leave the key field empty. Convert a .pfx or .p12 to PEM first."
      >
        <TextField
          value={draft.tls.clientCertPath}
          label="Client certificate path"
          placeholder="C:\\certs\\client.pem"
          onChange={(clientCertPath) => patchTls({ clientCertPath })}
        />
      </Field>

      <Field label="Client private key" hint="Only when the key is in a separate PEM file.">
        <TextField
          value={draft.tls.clientKeyPath}
          label="Client private key path"
          placeholder="C:\\certs\\client-key.pem"
          onChange={(clientKeyPath) => patchTls({ clientKeyPath })}
        />
      </Field>

      <Field label="Extra certificate authorities" hint="A PEM bundle, added to the system roots.">
        <TextField
          value={draft.tls.caPath}
          label="Certificate authority bundle path"
          placeholder="C:\\certs\\corporate-ca.pem"
          onChange={(caPath) => patchTls({ caPath })}
        />
      </Field>

      <Field
        label="Accept any certificate"
        hint="Turns off the check that makes HTTPS mean anything. Only for a development server you control."
      >
        <Checkbox
          ariaLabel="Accept any certificate"
          checked={draft.tls.allowInvalidCertificates}
          onChange={(allowInvalidCertificates) => patchTls({ allowInvalidCertificates })}
        />
      </Field>

      {draft.tls.allowInvalidCertificates && (
        <p className="settings-warning">
          Certificate verification is off. Anything on the network between you and the server can
          read and change these requests.
        </p>
      )}

      {error && <p className="settings-warning">{error}</p>}

      <div className="settings-actions">
        <Button onClick={() => void apply()} disabled={applying || !changed}>
          {applying ? "Applying…" : "Apply network settings"}
        </Button>
        {changed && !applying && (
          <span className="settings-unit">Not applied yet.</span>
        )}
      </div>

      <CookieSection />
    </section>
  );
}

/**
 * The cookies the session is holding.
 *
 * A stale session cookie is one of the hardest failures to diagnose — the
 * request is identical and the answer is not — so being able to see and drop
 * them matters more than it sounds. Values are never listed: a cookie is
 * usually a credential, and this list is the sort of thing that ends up in a
 * screenshot.
 */
function CookieSection() {
  const [cookies, setCookies] = useState<CookieRecord[] | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => {
    listCookies()
      .then(setCookies)
      .catch(() => setCookies([]));
  };

  useEffect(refresh, []);

  const clear = async () => {
    setBusy(true);
    try {
      await clearCookies();
      notify("Cookies cleared", "success");
    } catch {
      notify("The cookies could not be cleared", "error");
    }
    setBusy(false);
    refresh();
  };

  return (
    <>
      <h3 className="settings-subheading">Cookies</h3>

      <p className="settings-note">
        Fogo keeps cookies for as long as it is open, so a request that logs in is followed by ones
        that are signed in. They are never written to disk, and their values are not shown here.
      </p>

      {cookies === null ? (
        <p className="settings-note">Reading…</p>
      ) : cookies.length === 0 ? (
        <p className="settings-note">No cookies have been set in this session.</p>
      ) : (
        <table className="settings-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Host</th>
              <th>Path</th>
              <th>Expires</th>
            </tr>
          </thead>
          <tbody>
            {cookies.map((cookie) => (
              <tr key={`${cookie.domain}${cookie.path}${cookie.name}`}>
                <td>
                  {cookie.name}
                  {cookie.httpOnly && <span className="settings-tag">HttpOnly</span>}
                  {cookie.secure && <span className="settings-tag">Secure</span>}
                </td>
                <td>{cookie.domain}</td>
                <td>{cookie.path}</td>
                <td>{cookie.expires || "when Fogo closes"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <div className="settings-actions">
        <Button variant="ghost" onClick={refresh}>
          Refresh
        </Button>
        <Button
          variant="danger"
          disabled={busy || (cookies?.length ?? 0) === 0}
          onClick={() => void clear()}
        >
          Clear all cookies
        </Button>
      </div>
    </>
  );
}

function EditorSection() {
  const editorFontSize = useSettingsStore((s) => s.editorFontSize);
  const set = useSettingsStore((s) => s.set);

  return (
    <section className="settings-section">
      <h2>Editor</h2>

      <Field
        label="Editor font size"
        hint={`${editorFontSize}px. Used by the body editor, the response viewer and generated code.`}
      >
        <input
          type="range"
          className="settings-range"
          min={EDITOR_FONT_SIZE_RANGE.min}
          max={EDITOR_FONT_SIZE_RANGE.max}
          step={0.5}
          value={editorFontSize}
          onChange={(e) => set("editorFontSize", Number(e.target.value))}
          aria-label="Editor font size"
        />
      </Field>

      <div className="settings-preview">
        <code style={{ fontSize: `${editorFontSize}px` }}>
          {'{ "name": "fogo", "size": 1 }'}
        </code>
      </div>
    </section>
  );
}

function PrivacySection() {
  const recordHistory = useSettingsStore((s) => s.recordHistory);
  const historyLimit = useSettingsStore((s) => s.historyLimit);
  const set = useSettingsStore((s) => s.set);

  return (
    <section className="settings-section">
      <h2>Privacy</h2>

      <Field label="Record history" hint="Turn off to stop recording executed requests.">
        <Checkbox checked={recordHistory} onChange={(v) => set("recordHistory", v)} />
      </Field>

      <Field
        label="History limit"
        hint="Entries kept per workspace. The oldest are removed beyond this."
      >
        <NumberField
          value={historyLimit}
          min={100}
          max={100000}
          label="History limit"
          onCommit={(value) => set("historyLimit", value)}
        />
      </Field>

      <p className="settings-note">
        Fogo sends nothing anywhere except the requests you run. There is no telemetry, no analytics
        and no account. Credentials are kept in the system credential store, never in the database,
        and never written to the log or to history.
      </p>
    </section>
  );
}

function DataSection() {
  const clearHistory = useLibraryStore((s) => s.clearHistory);
  const databasePath = useLibraryStore((s) => s.databasePath);
  const collectionsRoot = useSettingsStore((s) => s.collectionsRoot);
  const set = useSettingsStore((s) => s.set);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    appInfo().then(setInfo).catch(() => setInfo(null));
  }, []);

  return (
    <section className="settings-section">
      <h2>Data</h2>

      <Field label="Database" hint="Everything except secrets is kept in this file.">
        <code className="settings-path">{databasePath ?? info?.databaseFile ?? "—"}</code>
      </Field>

      <Field
        label="Collections folder"
        hint="Where a collection goes when it is saved to a folder and no other place is chosen. Leave empty for your Documents folder; point it at where you keep repositories and saving stops asking anything."
      >
        <div className="settings-inline">
          <TextField
            value={collectionsRoot}
            label="Collections folder"
            placeholder="Documents\\Fogo Collections"
            onChange={(value) => set("collectionsRoot", value)}
          />
          <Button
            size="sm"
            variant="ghost"
            onClick={async () => {
              const chosen = await chooseFolder("Where should collections be saved?");
              if (chosen) set("collectionsRoot", chosen);
            }}
          >
            Browse…
          </Button>
        </div>
      </Field>

      <Field label="Log file" hint="Rotated at 5 MB. Credentials are never written to it.">
        <code className="settings-path">{info?.logFile ?? "—"}</code>
      </Field>

      <Field label="Secrets" hint="Held by the operating system, not by Fogo.">
        <code className="settings-path">{info?.secretStore ?? "—"}</code>
      </Field>

      <Field label="Clear history" hint="Removes every history entry in the active workspace.">
        <Button
          size="sm"
          variant="danger"
          onClick={async () => {
            const confirmed = await confirmAction({
              title: "Clear history?",
              message: "Every entry in this workspace will be removed.",
              confirmLabel: "Clear history",
            });
            if (confirmed) await clearHistory();
          }}
        >
          Clear
        </Button>
      </Field>

      <p className="settings-note">
        Backup and export are not built yet. To back up by hand, copy the database file above while
        Fogo is closed.
      </p>
    </section>
  );
}

function UpdatesSection() {
  return (
    <section className="settings-section">
      <h2>Updates</h2>

      {/* This was a channel picker. With no update system behind it, choosing
          a channel did nothing — a control that pretends to have an effect is
          worse than no control, so it states the fact instead. */}
      <p className="settings-note">
        This is a <strong>beta</strong> build. Automatic updates are not built: Fogo does not
        contact any server on its own, so it will not tell you when a new version exists — you
        install a new build yourself.
      </p>
    </section>
  );
}

function AboutSection() {
  const plan = useSettingsStore((s) => s.plan);
  const [info, setInfo] = useState<AppInfo | null>(null);

  useEffect(() => {
    if (!isTauri()) return;
    appInfo().then(setInfo).catch(() => setInfo(null));
  }, []);

  return (
    <section className="settings-section">
      <h2>About</h2>

      <dl className="settings-about">
        <div>
          <dt>Version</dt>
          {/* The channel is part of what this build is called, not a separate
              fact: "0.1.0" alone would read as a finished release. */}
          <dd>
            {info?.version ?? "—"}
            {info?.channel === "beta" && " Beta"}
          </dd>
        </div>
        <div>
          <dt>Build</dt>
          <dd>{info?.build ?? "—"}</dd>
        </div>
        <div>
          <dt>Channel</dt>
          <dd>{info?.channel ?? "—"}</dd>
        </div>
        <div>
          <dt>Database schema</dt>
          <dd>v{info?.schemaVersion ?? "—"}</dd>
        </div>
        <div>
          <dt>Plan</dt>
          <dd>{PLAN_LABELS[plan]}</dd>
        </div>
      </dl>

      {/* Grouped, because there are twenty-two of them: a flat list is a wall
          nobody reads, and this screen exists precisely so people find out
          what is in here. */}
      <h3 className="settings-subhead">Features</h3>
      {GROUP_ORDER.map((group) => {
        const inGroup = capabilitiesInGroup(group);
        if (inGroup.length === 0) return null;

        return (
          <div className="settings-capability-group" key={group}>
            <h4 className="settings-group-name">{group}</h4>
            <ul className="settings-capabilities">
              {inGroup.map((capability) => {
                const capabilityInfo = CAPABILITIES[capability];
                const reason = whyNot(capability, plan);
                return (
                  <li key={capability} className={reason ? "settings-capability-off" : ""}>
                    <span className="settings-capability-icon">
                      {reason ? <X size={12} /> : <Check size={12} />}
                    </span>
                    <span className="settings-capability-label">{capabilityInfo.label}</span>
                    {reason && <span className="settings-capability-reason">{reason}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}

      <p className="settings-note">
        Everything Fogo does today is free and works offline. The entries under Planned name
        features that are not written — there is nothing to buy, and nothing is withheld.
      </p>

      <p className="settings-note settings-note-quiet">
        <ExternalLink size={11} /> Secrets: {info?.secretStore ?? "—"}
      </p>
    </section>
  );
}
