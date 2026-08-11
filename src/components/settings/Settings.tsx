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
import { CAPABILITIES, PLAN_LABELS, whyNot, type Capability } from "../../core/capabilities";
import { appInfo, isTauri, type AppInfo } from "../../core/api";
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

function NetworkSection() {
  const defaultTimeoutMs = useSettingsStore((s) => s.defaultTimeoutMs);
  const followRedirects = useSettingsStore((s) => s.followRedirects);
  const set = useSettingsStore((s) => s.set);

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
        <Checkbox checked={followRedirects} onChange={(v) => set("followRedirects", v)} />
      </Field>

      <p className="settings-note">
        Volt uses the system trust store for TLS, so certificates installed on this machine — including
        a corporate CA — are trusted. Proxy settings and custom client certificates are not
        configurable yet.
      </p>
    </section>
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
          {'{ "name": "volt", "size": 1 }'}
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
        Volt sends nothing anywhere except the requests you run. There is no telemetry, no analytics
        and no account. Credentials are kept in the system credential store, never in the database,
        and never written to the log or to history.
      </p>
    </section>
  );
}

function DataSection() {
  const clearHistory = useLibraryStore((s) => s.clearHistory);
  const databasePath = useLibraryStore((s) => s.databasePath);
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

      <Field label="Log file" hint="Rotated at 5 MB. Credentials are never written to it.">
        <code className="settings-path">{info?.logFile ?? "—"}</code>
      </Field>

      <Field label="Secrets" hint="Held by the operating system, not by Volt.">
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
        Volt is closed.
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
        This is a <strong>beta</strong> build. Automatic updates are not built: Volt does not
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

  const capabilities = Object.keys(CAPABILITIES) as Capability[];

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

      <h3 className="settings-subhead">Features</h3>
      <ul className="settings-capabilities">
        {capabilities.map((capability) => {
          const info = CAPABILITIES[capability];
          const reason = whyNot(capability, plan);
          return (
            <li key={capability} className={reason ? "settings-capability-off" : ""}>
              <span className="settings-capability-icon">
                {reason ? <X size={12} /> : <Check size={12} />}
              </span>
              <span className="settings-capability-label">{info.label}</span>
              {reason && <span className="settings-capability-reason">{reason}</span>}
            </li>
          );
        })}
      </ul>

      <p className="settings-note">
        Everything Volt does today is free and works offline. The Pro and Team entries above name
        features that are planned but not written — there is nothing to buy, and nothing is
        withheld.
      </p>

      <p className="settings-note settings-note-quiet">
        <ExternalLink size={11} /> Secrets: {info?.secretStore ?? "—"}
      </p>
    </section>
  );
}
