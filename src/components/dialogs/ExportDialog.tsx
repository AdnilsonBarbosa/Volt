import { useEffect, useMemo, useState } from "react";
import { Download, Copy, Check } from "lucide-react";
import { Modal } from "../ui/Modal";
import { Button } from "../ui/Button";
import { ShareMenu } from "../ui/ShareMenu";
import { VirtualCodeView } from "../ui/VirtualCodeView";
import { useLibraryStore } from "../../store/libraryStore";
import type { ExportDialogRequest } from "../../store/dialogStore";
import { getRequest, type SavedRequest } from "../../core/storage";
import { notify } from "../../core/notify";
import { curlFormat, postmanFormat, fogoFormat, type ExportFormat } from "../../core/export";
import { markdownFormat } from "../../core/docs/markdown";
import { htmlFormat } from "../../core/docs/html";
import { buildExportTree } from "../../core/export/build";
import { slugify } from "../../core/codegen/normalize";

const GROUPS: { title: string; formats: ExportFormat[] }[] = [
  { title: "Data", formats: [fogoFormat, postmanFormat, curlFormat] },
  { title: "Documentation", formats: [markdownFormat, htmlFormat] },
];

const FORMATS: ExportFormat[] = GROUPS.flatMap((group) => group.formats);

export function ExportDialog({ request }: { request: ExportDialogRequest }) {
  const tree = useLibraryStore((s) => s.tree);
  const environments = useLibraryStore((s) => s.environments);
  const activeEnvironmentId = useLibraryStore((s) => s.activeEnvironmentId);

  const [loaded, setLoaded] = useState<Record<string, SavedRequest> | null>(null);
  const [failed, setFailed] = useState(0);
  const [formatId, setFormatId] = useState(fogoFormat.id);
  const [copied, setCopied] = useState(false);

  const collectionId = request.collectionId;
  const close = () => request.resolve();

  // The sidebar tree carries only what it needs to draw a row, so every request
  // in the collection is loaded in full before anything can be rendered.
  useEffect(() => {
    let cancelled = false;
    const ids = tree.requests.filter((r) => r.collectionId === collectionId).map((r) => r.id);

    void (async () => {
      const map: Record<string, SavedRequest> = {};
      let missing = 0;

      for (const id of ids) {
        try {
          map[id] = await getRequest(id);
        } catch {
          // One unreadable request must not cost the user the whole export.
          missing += 1;
        }
      }

      if (cancelled) return;
      setLoaded(map);
      setFailed(missing);
    })();

    return () => {
      cancelled = true;
    };
    // Loading once, on open: re-running on every tree change would restart the
    // load while the user is reading the preview.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionId]);

  const format = FORMATS.find((f) => f.id === formatId) ?? fogoFormat;
  const environment = environments.find((e) => e.id === activeEnvironmentId) ?? null;

  const exported = useMemo(() => {
    if (!loaded) return null;
    const built = buildExportTree(tree, collectionId, loaded, environment);
    if (!built) return null;
    return { text: format.render(built), name: `${slugify(built.name)}${format.extension}` };
  }, [tree, collectionId, loaded, environment, format]);

  const copy = async () => {
    if (!exported) return;
    try {
      await navigator.clipboard.writeText(exported.text);
      setCopied(true);
      notify("Copied", "success");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      notify("Could not copy to the clipboard", "error");
    }
  };

  const save = () => {
    if (!exported) return;
    const blob = new Blob([exported.text], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = exported.name;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify(`Saved as ${exported.name}`, "success");
  };

  return (
    <Modal
      title="Export collection"
      size="wide"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Close</Button>
          <ShareMenu
            title={exported?.name ?? "export"}
            text={exported?.text ?? ""}
            disabled={!exported}
            className="btn btn-default btn-md"
          />
          <Button onClick={() => void copy()} disabled={!exported}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {copied ? "Copied" : "Copy"}
          </Button>
          <Button variant="primary" onClick={save} disabled={!exported}>
            <Download size={13} />
            Save file
          </Button>
        </>
      }
    >
      <div className="export">
        <div role="radiogroup" aria-label="Export format">
          {GROUPS.map((group) => (
            <div className="export-group" key={group.title}>
              <span className="export-group-title">{group.title}</span>
              <div className="export-formats">
                {group.formats.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="radio"
                    aria-checked={option.id === formatId}
                    className={`export-format ${option.id === formatId ? "export-format-active" : ""}`}
                    onClick={() => setFormatId(option.id)}
                  >
                    <span className="export-format-label">{option.label}</span>
                    <span className="export-format-desc">{option.description}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>

        {exported ? (
          <>
            <div className="export-preview">
              <span className="export-filename">{exported.name}</span>
              <VirtualCodeView
                text={exported.text}
                language={format.id === "fogo" || format.id === "postman" ? "json" : "text"}
              />
            </div>

            {failed > 0 && (
              <p className="export-warning" role="alert">
                {failed === 1
                  ? "1 request could not be read and is not in this file."
                  : `${failed} requests could not be read and are not in this file.`}
              </p>
            )}

            <p className="import-note">
              {format.id === "fogo" || format.id === "postman"
                ? "Secret values are not exported. Their names are, so the file says what needs filling in."
                : "Secret values are not exported, and credentials written directly into a header or parameter are replaced with placeholders."}
            </p>
          </>
        ) : (
          <p className="dialog-message">{loaded ? "That collection is gone." : "Reading…"}</p>
        )}
      </div>
    </Modal>
  );
}
