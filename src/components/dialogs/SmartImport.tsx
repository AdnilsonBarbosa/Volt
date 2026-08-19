import { useCallback, useEffect, useRef, useState } from "react";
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
import { batchTotals, parseBatch, type BatchOutcome } from "../../core/import/batch";
import { baseName, looksLikeZip, readZip, ZipError } from "../../core/import/zip";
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
  "fogo",
  "postman-collection",
  "postman-environment",
  "openapi",
];

interface SmartImportProps {
  onClose: () => void;
  /**
   * Files dropped on the window rather than into this dialog.
   *
   * A recognised format skips the empty paste box and goes straight to the
   * preview — the user already chose the file by dropping it. An unknown or
   * uncertain file still lands on the input stage so the format can be picked.
   */
  initialFiles?: File[];
}

export function SmartImport({ onClose, initialFiles }: SmartImportProps) {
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
  /** Set when several files were taken at once; drives the per-file summary. */
  const [batch, setBatch] = useState<BatchOutcome | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const seeded = useRef(false);

  // Detection runs as the user types, so the format is named before they commit.
  const detection = text.trim() === "" ? null : safeDetect(text, fileName);

  /** Variables the workspace already provides, so they are not called missing. */
  const knownVariables = environments.flatMap((e) => e.variables.map((v) => v.name));

  /**
   * Takes whatever was dropped or picked.
   *
   * One file behaves as it always has — shown in the box so it can be read and
   * the format confirmed. Several go straight to a combined preview, because
   * exporting a Postman workspace gives one file per collection and reviewing
   * twenty textareas would be worse than useless.
   *
   * `advance` is for a drop on the window itself: the file is already chosen,
   * so a confident detection skips the paste box and opens the preview.
   */
  const readFiles = useCallback(
    async (files: File[], options: { advance?: boolean } = {}) => {
      if (files.length === 0) return;

      const known = environments.flatMap((e) => e.variables.map((v) => v.name));
      setError(null);
      setBusy(true);
      try {
        const contents: { name: string; text: string }[] = [];
        const unreadable: { name: string; reason: string }[] = [];
        let expandedAnArchive = false;

        for (const file of files) {
          const bytes = await bytesOf(file);

          // A Postman export arrives as a zip. Reading it here saves the user
          // unzipping it just so the importer can see inside.
          if (looksLikeZip(bytes)) {
            expandedAnArchive = true;
            try {
              const archive = await readZip(bytes);
              contents.push(
                ...archive.entries.map((entry) => ({ name: baseName(entry.name), text: entry.text })),
              );
              unreadable.push(...archive.skipped);
            } catch (caught) {
              unreadable.push({
                name: file.name,
                reason: caught instanceof ZipError ? caught.message : "the archive could not be read",
              });
            }
            continue;
          }

          contents.push({ name: file.name, text: new TextDecoder("utf-8").decode(bytes) });
        }

        // One plain file still behaves as it always has: shown in the box so the
        // format can be checked and corrected before importing — unless the
        // drop came from outside the dialog and the format is already clear.
        if (files.length === 1 && !expandedAnArchive && contents.length === 1) {
          const single = contents[0];
          setText(single.text);
          setFileName(single.name);

          if (options.advance) {
            const detection = safeDetect(single.text, single.name);
            if (detection.format !== "unknown" && !detection.uncertain) {
              try {
                const result = parseImport(single.text, { fileName: single.name });
                setBatch(null);
                setStage({
                  kind: "preview",
                  result,
                  audit: auditVariables(result, known),
                });
                return;
              } catch (caught) {
                if (caught instanceof ImportError) {
                  setError({ message: caught.message, hint: caught.hint });
                } else {
                  setError({ message: "The content could not be read." });
                }
                return;
              }
            }
          }
          return;
        }

        const parsed = parseBatch(contents, {
          collections: collections.map((c) => c.name),
          environments: environments.map((e) => e.name),
        });

        // Members the archive would not give up are listed beside the files that
        // parsed, so "18 of 20" is visible rather than implied.
        const outcome: BatchOutcome = {
          ...parsed,
          failed: parsed.failed + unreadable.length,
          entries: [
            ...parsed.entries,
            ...unreadable.map((item) => ({
              fileName: item.name,
              format: null,
              collections: 0,
              environments: 0,
              requests: 0,
              error: { message: item.reason },
            })),
          ],
        };

        if (outcome.merged.collections.length === 0 && outcome.merged.environments.length === 0) {
          setBatch(outcome);
          setError({
            message: `None of the ${files.length} files could be read.`,
            hint: "Export from Postman as Collection v2.1, or check the files are the exported JSON.",
          });
          return;
        }

        setBatch(outcome);
        setFileName(undefined);
        setStage({
          kind: "preview",
          result: outcome.merged,
          audit: auditVariables(outcome.merged, known),
        });
      } finally {
        setBusy(false);
      }
    },
    [collections, environments],
  );

  useEffect(() => {
    if (seeded.current || !initialFiles?.length) return;
    seeded.current = true;
    void readFiles(initialFiles, { advance: true });
  }, [initialFiles, readFiles]);

  // Dropping anywhere on the dialog accepts the files.
  const onDrop = (event: React.DragEvent) => {
    event.preventDefault();
    setDragging(false);
    void readFiles(Array.from(event.dataTransfer.files));
  };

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

        // Only an imported *environment file* gets here now: a collection's
        // own variables go onto the collection, which is always on and needs
        // no selecting. An environment that nothing has selected would still
        // be inert, so the first one imported is made active.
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
            <span>Drop files or a .zip here — or anywhere in the window — or paste below.</span>
            <button className="tool-btn" onClick={() => fileInputRef.current?.click()}>
              Choose files
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept=".json,.yaml,.yml,.txt,.sh,.zip"
              className="import-file-input"
              onChange={(e) => void readFiles(Array.from(e.target.files ?? []))}
            />
          </div>

          <p className="import-hint">
            A Postman <em>Export Data</em> zip can be dropped as it downloaded — every collection
            and environment inside comes over in one step. Several loose files work the same way.
          </p>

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

      {stage.kind === "preview" && (
        <>
          {batch && <BatchSummary outcome={batch} />}
          <Preview result={stage.result} audit={stage.audit} />
        </>
      )}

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

/**
 * What each file in a multi-file import turned out to be.
 *
 * Shown above the usual preview rather than instead of it: the preview answers
 * "what will I get", this answers "did every file come through". A file that
 * failed is named — silently importing nineteen of twenty would be worse than
 * refusing all twenty.
 */
function BatchSummary({ outcome }: { outcome: BatchOutcome }) {
  const totals = batchTotals(outcome);
  const workspaceClashes = outcome.duplicates.filter((d) => d.against === "workspace");
  const batchClashes = outcome.duplicates.filter((d) => d.against === "batch");

  return (
    <div className="import-batch">
      <div className="import-batch-head">
        <strong>{outcome.entries.length} files</strong> — {totals.collections} collections,{" "}
        {totals.environments} environments, {totals.requests} requests
        {outcome.failed > 0 && (
          <span className="import-batch-failed"> · {outcome.failed} could not be read</span>
        )}
      </div>

      <ul className="import-batch-list">
        {outcome.entries.map((entry) => (
          <li
            key={entry.fileName}
            className={entry.error ? "import-batch-item-bad" : "import-batch-item"}
          >
            <FileJson size={12} />
            <span className="import-batch-name">{entry.fileName}</span>
            {entry.error ? (
              <span className="import-batch-note">{entry.error.message}</span>
            ) : (
              <span className="import-batch-note">
                {FORMAT_LABELS[entry.format!] ?? entry.format}
                {entry.requests > 0 && ` · ${entry.requests} requests`}
                {entry.environments > 0 && ` · ${entry.environments} environments`}
              </span>
            )}
          </li>
        ))}
      </ul>

      {workspaceClashes.length > 0 && (
        <p className="import-batch-duplicates">
          Already in this workspace: {workspaceClashes.map((d) => d.name).join(", ")}. They will be
          imported alongside the existing ones, with a numbered name — nothing is overwritten.
        </p>
      )}

      {batchClashes.length > 0 && (
        <p className="import-batch-duplicates">
          Repeated across the chosen files: {batchClashes.map((d) => d.name).join(", ")}.
        </p>
      )}
    </div>
  );
}

/**
 * Bytes of a dropped file.
 *
 * `File.arrayBuffer()` is the modern path. jsdom's Blob does not implement it,
 * so FileReader is the fallback — the same API the dialog's file input has
 * always been able to rely on in a real browser.
 */
async function bytesOf(file: File): Promise<Uint8Array> {
  if (typeof file.arrayBuffer === "function") {
    try {
      return new Uint8Array(await file.arrayBuffer());
    } catch {
      // Fall through rather than treating a readable file as empty.
    }
  }

  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("The file could not be read."));
    reader.readAsArrayBuffer(file);
  });
  return new Uint8Array(buffer);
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
