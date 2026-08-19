import { useMemo, useState } from "react";
import { Copy, Check, Download, RefreshCw, ShieldAlert, X } from "lucide-react";
import { Button } from "../ui/Button";
import { ShareMenu } from "../ui/ShareMenu";
import { VirtualCodeView } from "../ui/VirtualCodeView";
import {
  generateCode,
  generatorById,
  generatorGroups,
  DEFAULT_GENERATOR,
} from "../../core/codegen";
import { toLanguage } from "../../core/highlight";
import type { VariableMode } from "../../core/codegen/normalize";
import { useActiveEnvironment, useLibraryStore } from "../../store/libraryStore";
import { notify } from "../../core/notify";
import type { AuthConfig, RequestSpec } from "../../core/types";

interface CodePanelProps {
  request: RequestSpec;
  /** The collection's authorization, when the request inherits it. */
  inherited?: AuthConfig | null;
  onClose: () => void;
}

/**
 * The Generate Code side panel.
 *
 * Secrets are replaced with named placeholders by default, and the panel says
 * so — generated code is pasted into issues and chat windows, and a token that
 * leaves this way is as leaked as one committed to a repository.
 */
export function CodePanel({ request, inherited = null, onClose }: CodePanelProps) {
  const environment = useActiveEnvironment();
  const hasEnvironment = useLibraryStore((s) => s.environments.length > 0);

  const [generatorId, setGeneratorId] = useState(DEFAULT_GENERATOR);
  const [mode, setMode] = useState<VariableMode>("keep");
  const [copied, setCopied] = useState(false);
  const [nonce, setNonce] = useState(0);

  const result = useMemo(
    () => generateCode(request, generatorId, { mode, environment, inherited }),
    // `nonce` lets Regenerate force a recompute after an edit elsewhere.
    [request, generatorId, mode, environment, inherited, nonce],
  );

  const groups = useMemo(() => generatorGroups(), []);
  const generator = useMemo(() => generatorById(generatorId), [generatorId]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(result.code);
      setCopied(true);
      notify("Code copied", "success");
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      notify("Could not copy to the clipboard", "error");
    }
  };

  const save = () => {
    // A Blob download works in the webview without a filesystem permission.
    const blob = new Blob([result.code], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = result.fileName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    notify(`Saved as ${result.fileName}`, "success");
  };

  return (
    <aside className="code-panel" aria-label="Generated code">
      <div className="code-panel-head">
        <span className="code-panel-title">Code</span>
        <button className="code-panel-close" onClick={onClose} aria-label="Close code panel">
          <X size={14} />
        </button>
      </div>

      <div className="code-panel-controls">
        <select
          className="select code-language"
          value={generatorId}
          onChange={(e) => setGeneratorId(e.target.value)}
          aria-label="Language"
        >
          {groups.map((group) => (
            <optgroup key={group.group} label={group.group}>
              {group.generators.map((generator) => (
                <option key={generator.id} value={generator.id}>
                  {generator.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        <div className="code-mode" role="group" aria-label="Variables">
          <button
            className={`code-mode-btn ${mode === "keep" ? "code-mode-active" : ""}`}
            onClick={() => setMode("keep")}
            title="Leave {{variables}} in the generated code"
          >
            Use variables
          </button>
          <button
            className={`code-mode-btn ${mode === "resolve" ? "code-mode-active" : ""}`}
            onClick={() => setMode("resolve")}
            disabled={!hasEnvironment}
            title={
              hasEnvironment
                ? "Substitute values from the active environment"
                : "Create an environment to resolve variables"
            }
          >
            Resolve
          </button>
        </div>
      </div>

      {/* Digest is answered against a nonce the server issues, so only a
          client that performs the exchange itself can express it. cURL can;
          the rest would silently emit an unauthenticated request. */}
      {result.request.auth.kind === "digest" && generatorId !== "curl" && (
        <div className="code-secret-notice">
          <ShieldAlert size={13} />
          <span>
            This request uses Digest authentication, which cannot be written as a header. The
            snippet below is unauthenticated — use the cURL version, or your library's own digest
            option.
          </span>
        </div>
      )}

      {result.request.containsSecretPlaceholder && (
        <div className="code-secret-notice">
          <ShieldAlert size={13} />
          <span>
            This request contains secret values. They were replaced with{" "}
            {result.request.placeholders.slice(0, 3).join(", ")}
            {result.request.placeholders.length > 3 && " and others"}.
          </span>
        </div>
      )}

      <div className="code-panel-body">
        {/* The generators have always named their language; until now nothing
            read it and every snippet came out one colour. */}
        <VirtualCodeView text={result.code} language={toLanguage(generator?.language)} />
      </div>

      <div className="code-panel-actions">
        <span className="code-filename">{result.fileName}</span>
        <button className="tool-btn" onClick={() => setNonce((n) => n + 1)} title="Regenerate">
          <RefreshCw size={13} />
          Regenerate
        </button>
        <button className="tool-btn" onClick={save} title="Save to a file">
          <Download size={13} />
          Save
        </button>
        <ShareMenu title={result.fileName} text={result.code} />
        <Button size="sm" variant="primary" onClick={() => void copy()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </aside>
  );
}
