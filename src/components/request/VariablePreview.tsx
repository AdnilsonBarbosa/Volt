import { useEffect, useState } from "react";
import { previewVariables, isTauri, type VariablePreview as Preview } from "../../core/api";
import { useLibraryStore } from "../../store/libraryStore";
import { useActiveTab } from "../../store/appStore";
import { runtimeVariables, useRuntimeStore } from "../../store/runtimeStore";

/**
 * Shows what a URL resolves to under the active environment.
 *
 * The resolved text arrives already masked from the backend, so a secret's
 * value cannot be read here even when it is substituted in.
 */
export function VariablePreview({ text }: { text: string }) {
  const environmentId = useLibraryStore((s) => s.activeEnvironmentId);
  // The preview resolves through the same layers a send does, so it cannot
  // report a collection's own variable as missing.
  const workspaceId = useLibraryStore((s) => s.activeWorkspaceId);
  const collectionId = useActiveTab()?.saved?.collectionId ?? null;
  // Captured values participate, so a `{{token}}` pulled from a login does not
  // show up here as missing.
  const captured = useRuntimeStore((s) => s.variables);
  const [preview, setPreview] = useState<Preview | null>(null);

  const hasPlaceholder = text.includes("{{");

  useEffect(() => {
    if (!hasPlaceholder || !isTauri()) {
      setPreview(null);
      return;
    }

    // Debounced: this runs while the user types the URL.
    let cancelled = false;
    const timer = window.setTimeout(() => {
      previewVariables(text, environmentId, runtimeVariables(), collectionId, workspaceId)
        .then((result) => {
          if (!cancelled) setPreview(result);
        })
        .catch(() => {
          if (!cancelled) setPreview(null);
        });
    }, 200);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [text, environmentId, collectionId, workspaceId, hasPlaceholder, captured]);

  if (!preview || !hasPlaceholder) return null;

  const missing = preview.unresolved;

  // Which variables are missing is shown by the chips below, one per variable
  // and each fixable in place. Naming them here too would say the same thing
  // twice, so this line only reports the URL that would actually be sent.
  if (missing.length > 0) {
    return (
      <div className="var-preview var-preview-error">
        <span className="var-preview-label">Not ready to send</span>
        <span className="var-preview-hint">
          {environmentId
            ? `${missing.length} variable${missing.length === 1 ? "" : "s"} still need${missing.length === 1 ? "s" : ""} a value`
            : "no environment selected"}
        </span>
      </div>
    );
  }

  return (
    <div className="var-preview">
      <span className="var-preview-label">Resolved</span>
      <span className="var-preview-value">{preview.text}</span>
    </div>
  );
}
