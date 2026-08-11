import { useCallback, useRef, useState } from "react";
import { Upload, FileJson, AlertTriangle, Check } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { useLibraryStore } from "../../store/libraryStore";
import { notify } from "../../core/notify";
import {
  detectFormat,
  FORMAT_LABELS,
  parseImport,
  prepareInput,
} from "../../core/import/detect";
import { persistImport, type PersistOutcome } from "../../core/import/persist";
import { auditVariables, type VariableAudit } from "../../core/import/variables";
import {
  countResult,
  ImportError,
  type ImportFormat,
  type ImportResult,
} from "../../core/import/types";

type Stage =
  | { kind: "input" }
  | { kind: "preview"; result: ImportResult; audit: VariableAudit }
  | {
      kind: "done";
      outcome: PersistOutcome;
      warnings: ImportResult["warnings"];
      audit: VariableAudit;
    };

/** Formats the user can pick when detection is unsure. */
const SELECTABLE: ImportFormat[] = [
  "curl",
  "volt",
  "postman-collection",
  "postman-environment",
  "openapi",
];

interface SmartImportProps {
  onClose: () => void;
}

export function SmartImport({ onClose }: SmartImportProps) {
  const workspaceId = useLibraryStore((s) => s.activeWorkspaceId);
  const refreshTree = useLibraryStore((s) => s.refreshTree);
  const refreshEnvironments = useLibraryStore((s) => s.refreshEnvironments);
  const selectEnvironment = useLibraryStore((s) => s.selectEnvironment);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);
  const collections = useLibraryStore((s) => s.tree.collections);
  const environments = useLibraryStore((s) => s.environments);

  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | undefined>();
  const [stage, setStage] = useState<Stage>({ kind: "input" });
  const [error, setError] = useState<{ message: string; hint?: string } | null>(null);
  const [forced, setForced] = useState<ImportFormat | "">("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [showWarnings, setShowWarnings] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Detection runs as the user types, so the format is named before they commit.
  const detection = text.trim() === "" ? null : safeDetect(text, fileName);

  const readFile = useCallback(async (file: File) => {
    setError(null);
    try {
      const content = await file.text();
      setText(content);
      setFileName(file.name);
    } catch {
      setError({ message: "That file could not be read." });
    }
  }, []);

  // Dropping anywhere on the dialog accepts the file.
  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file) void readFile(file);
  };

  /** Variables the workspace already provides, so they are not called missing. */
  const knownVariables = environments.flatMap((e) => e.variables.map((v) => v.name));

  const analyse = () => {
    setError(null);
    try {
      const result = parseImport(text, {
        fileName,
        forceFormat: forced === "" ? undefined : forced,
      });
      setStage({ kind: "preview", result, audit: auditVariables(result, knownVariables) });
    } catch (caught) {
      if (caught instanceof ImportError) {
        setError({ message: caught.message, hint: caught.hint });
      } else {
        setError({ message: "The content could not be read." });
      }
    }
  };

  const confirm = async (result: ImportResult, audit: VariableAudit) => {
    if (!workspaceId) return;
    setBusy(true);
    try {
      const outcome = await persistImport(result, workspaceId, {
        collections: collections.map((c) => c.name),
        environments: environments.map((e) => e.name),
      });

      await refreshTree();
      if (outcome.environments > 0) {
        await refreshEnvironments();

        // An imported collection's variables are useless until an environment
        // holding them is active. Selecting one here is what makes
        // `{{tipoDocumentoId}}` resolve straight after an import — without it
        // every template imports fine and then fails to send.
        //
        // A selection the user already made is left alone.
        if (activeEnvironmentId === null && outcome.environmentIds[0]) {
          selectEnvironment(outcome.environmentIds[0]);
        }
      }

      setStage({ kind: "done", outcome, warnings: result.warnings, audit });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Smart Import"
      size="wide"
      onClose={onClose}
      footer={<Footer stage={stage} busy={busy} onClose={onClose} onAnalyse={analyse} onConfirm={confirm} hasText={text.trim() !== ""} />}
    >
      {stage.kind === "input" && (
        <div
          className={`import-drop ${dragging ? "import-drop-active" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
        >
          <div className="import-drop-head">
            <Upload size={16} />
            <span>Drop a file here, or paste the content below.</span>
            <button className="tool-btn" onClick={() => fileInputRef.current?.click()}>
              Choose file
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,.yaml,.yml,.txt,.sh"
              className="import-file-input"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void readFile(file);
              }}
            />
          </div>

          <textarea
            className="import-textarea"
            value={text}
            spellCheck={false}
            placeholder={"curl https://api.example.com/users\n\nor a Postman collection, or an OpenAPI document…"}
            onChange={(e) => {
              setText(e.target.value);
              setFileName(undefined);
              setError(null);
            }}
          />

          {fileName && (
            <p className="import-filename">
              <FileJson size={13} /> {fileName}
            </p>
          )}

          {detection && (
            <div className="import-detection">
              {detection.format === "unknown" ? (
                <span className="import-detection-unknown">Format not recognised</span>
              ) : (
                <span>
                  Detected: <strong>{detection.label}</strong>
                  {detection.uncertain && " (unsure)"}
                </span>
              )}

              {(detection.uncertain || detection.format === "unknown") && (
                <select
                  className="select"
                  value={forced}
                  onChange={(e) => setForced(e.target.value as ImportFormat | "")}
                  aria-label="Import format"
                >
                  <option value="">Choose format…</option>
                  {SELECTABLE.map((format) => (
                    <option key={format} value={format}>
                      {FORMAT_LABELS[format]}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}

          {error && (
            <div className="import-error">
              <div className="import-error-message">{error.message}</div>
              {error.hint && <div className="import-error-hint">{error.hint}</div>}
            </div>
          )}
        </div>
      )}

      {stage.kind === "preview" && <Preview result={stage.result} audit={stage.audit} />}

      {stage.kind === "done" && (
        <Report
          outcome={stage.outcome}
          warnings={stage.warnings}
          audit={stage.audit}
          showWarnings={showWarnings}
          onToggleWarnings={() => setShowWarnings((v) => !v)}
        />
      )}
    </Modal>
  );
}

function safeDetect(text: string, fileName?: string) {
  try {
    return detectFormat(prepareInput(text, fileName));
  } catch {
    // A file that fails to parse has no detectable format yet; the error is
    // reported properly when the user asks to analyse it.
    return { format: "unknown" as ImportFormat, label: FORMAT_LABELS.unknown, confidence: 0, uncertain: true };
  }
}

function Preview({ result, audit }: { result: ImportResult; audit: VariableAudit }) {
  const counts = countResult(result);

  return (
    <div className="import-preview">
      <p className="import-preview-format">
        {FORMAT_LABELS[result.format]}
      </p>

      <dl className="import-counts">
        <Count label="Collections" value={counts.collections} />
        <Count label="Folders" value={counts.folders} />
        <Count label="Requests" value={counts.requests} />
        <Count label="Variables" value={counts.variables} />
      </dl>

      {audit.referenced.length > 0 && (
        <p className="import-note">
          These requests use {audit.referenced.length} variable
          {audit.referenced.length === 1 ? "" : "s"}
          {audit.unresolved.length > 0 && `, ${audit.unresolved.length} of which nothing defines`}.
        </p>
      )}

      {result.collections.map((collection) => (
        <div key={collection.name} className="import-tree">
          <div className="import-tree-root">{collection.name}</div>
          <TreeLines
            folders={collection.folders}
            requests={collection.requests.map((r) => `${r.method} ${r.name}`)}
            depth={1}
          />
        </div>
      ))}

      {result.warnings.length > 0 && (
        <div className="import-warnings">
          <div className="import-warnings-head">
            <AlertTriangle size={13} />
            {result.warnings.length} warning{result.warnings.length === 1 ? "" : "s"}
          </div>
          <ul>
            {result.warnings.slice(0, 8).map((warning, index) => (
              <li key={index}>
                <span className="import-warning-scope">{warning.scope}</span>
                {warning.message}
              </li>
            ))}
          </ul>
          {result.warnings.length > 8 && (
            <p className="import-warnings-more">
              and {result.warnings.length - 8} more.
            </p>
          )}
        </div>
      )}

      <p className="import-note">Nothing is written until you choose Import. Existing collections are not modified.</p>
    </div>
  );
}

/** Renders a few levels of the tree so the shape is visible before committing. */
function TreeLines({
  folders,
  requests,
  depth,
}: {
  folders: ImportResult["collections"][number]["folders"];
  requests: string[];
  depth: number;
}) {
  const MAX_DEPTH = 3;
  const MAX_ROWS = 6;

  return (
    <>
      {folders.slice(0, MAX_ROWS).map((folder) => (
        <div key={folder.name}>
          <div className="import-tree-row" style={{ paddingLeft: depth * 14 }}>
            {folder.name}
            <span className="import-tree-count">{folder.requests.length}</span>
          </div>
          {depth < MAX_DEPTH && (
            <TreeLines
              folders={folder.folders}
              requests={folder.requests.map((r) => `${r.method} ${r.name}`)}
              depth={depth + 1}
            />
          )}
        </div>
      ))}

      {requests.slice(0, MAX_ROWS).map((label, index) => (
        <div
          key={`${label}-${index}`}
          className="import-tree-row import-tree-request"
          style={{ paddingLeft: depth * 14 }}
        >
          {label}
        </div>
      ))}

      {requests.length > MAX_ROWS && (
        <div className="import-tree-row import-tree-more" style={{ paddingLeft: depth * 14 }}>
          and {requests.length - MAX_ROWS} more
        </div>
      )}
    </>
  );
}

function Count({ label, value }: { label: string; value: number }) {
  return (
    <div className="import-count">
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Report({
  outcome,
  warnings,
  audit,
  showWarnings,
  onToggleWarnings,
}: {
  outcome: PersistOutcome;
  warnings: ImportResult["warnings"];
  audit: VariableAudit;
  showWarnings: boolean;
  onToggleWarnings: () => void;
}) {
  return (
    <div className="import-report">
      <div className="import-report-head">
        <Check size={16} />
        Imported successfully
      </div>

      <dl className="import-counts">
        <Count label="Collections" value={outcome.collections} />
        <Count label="Folders" value={outcome.folders} />
        <Count label="Requests" value={outcome.requests} />
        <Count label="Variables" value={outcome.variables} />
      </dl>

      {audit.unresolved.length > 0 && (
        <UnresolvedVariables names={audit.unresolved} />
      )}

      {outcome.failures.length > 0 && (
        <div className="import-error">
          <div className="import-error-message">
            {outcome.failures.length} item{outcome.failures.length === 1 ? "" : "s"} could not be
            saved.
          </div>
          <ul className="import-failure-list">
            {outcome.failures.slice(0, 5).map((failure, index) => (
              <li key={index}>{failure}</li>
            ))}
          </ul>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="import-warnings">
          <button className="import-warnings-toggle" onClick={onToggleWarnings}>
            <AlertTriangle size={13} />
            {warnings.length} warning{warnings.length === 1 ? "" : "s"}
            <span className="import-warnings-chevron">{showWarnings ? "▾" : "▸"}</span>
          </button>
          {showWarnings && (
            <ul>
              {warnings.map((warning, index) => (
                <li key={index}>
                  <span className="import-warning-scope">{warning.scope}</span>
                  {warning.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Variables the imported requests use that nothing defines.
 *
 * Offering to create them here is the difference between an import that works
 * and one that leaves the user hunting through requests for `{{names}}`.
 */
function UnresolvedVariables({ names }: { names: string[] }) {
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);
  const createEnvironment = useLibraryStore((s) => s.createEnvironment);
  const saveVariables = useLibraryStore((s) => s.saveEnvironmentVariables);
  const selectEnvironment = useLibraryStore((s) => s.selectEnvironment);

  const [values, setValues] = useState<Record<string, string>>({});
  const [created, setCreated] = useState(false);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    try {
      // Add to the active environment, or make one if there is none.
      let target = environments.find((e) => e.id === activeEnvironmentId);
      if (!target) {
        const made = await createEnvironment("Imported variables");
        if (!made) return;
        target = made;
        selectEnvironment(made.id);
      }

      const existing = target.variables.map((variable, index) => ({
        ...variable,
        sortOrder: index,
        secretDirty: false,
      }));

      const additions = names
        .filter((name) => !existing.some((v) => v.name === name))
        .map((name, index) => ({
          id: `new-${name}`,
          name,
          value: values[name] ?? "",
          secret: false,
          enabled: true,
          sortOrder: existing.length + index,
          secretDirty: false,
        }));

      if (await saveVariables(target.id, [...existing, ...additions])) {
        setCreated(true);
      }
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <div className="import-unresolved import-unresolved-done">
        <Check size={13} />
        {names.length} variable{names.length === 1 ? "" : "s"} added to the active environment.
      </div>
    );
  }

  return (
    <div className="import-unresolved">
      <div className="import-unresolved-head">
        <AlertTriangle size={13} />
        {names.length} unresolved variable{names.length === 1 ? "" : "s"}
      </div>
      <p className="import-note">
        These are used by the imported requests but defined nowhere. Give them a value now,
        or leave them blank and fill them in later.
      </p>

      <div className="import-unresolved-list">
        {names.map((name) => (
          <label key={name} className="import-unresolved-row">
            <span className="import-unresolved-name">{name}</span>
            <input
              className="input"
              value={values[name] ?? ""}
              placeholder="Value"
              spellCheck={false}
              onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
            />
          </label>
        ))}
      </div>

      <Button size="sm" variant="primary" loading={busy} onClick={() => void create()}>
        Create variable{names.length === 1 ? "" : "s"}
      </Button>
    </div>
  );
}

function Footer({
  stage,
  busy,
  hasText,
  onClose,
  onAnalyse,
  onConfirm,
}: {
  stage: Stage;
  busy: boolean;
  hasText: boolean;
  onClose: () => void;
  onAnalyse: () => void;
  onConfirm: (result: ImportResult, audit: VariableAudit) => void;
}) {
  if (stage.kind === "input") {
    return (
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!hasText} onClick={onAnalyse}>
          Continue
        </Button>
      </>
    );
  }

  if (stage.kind === "preview") {
    return (
      <>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          variant="primary"
          loading={busy}
          onClick={() => onConfirm(stage.result, stage.audit)}
        >
          Import
        </Button>
      </>
    );
  }

  return (
    <Button
      variant="primary"
      onClick={() => {
        notify("Import complete", "success");
        onClose();
      }}
    >
      Done
    </Button>
  );
}
