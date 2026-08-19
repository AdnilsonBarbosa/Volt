import { Upload } from "lucide-react";

/**
 * Shown while a file is held over the window, anywhere — sidebar, editor,
 * empty state. The drop itself is handled on `window`; this is only the cue.
 */
export function ImportDropOverlay({ visible }: { visible: boolean }) {
  if (!visible) return null;

  return (
    <div className="import-global-drop" role="status">
      <div className="import-global-drop-card">
        <Upload size={22} />
        <strong>Drop to import</strong>
        <span>Postman, OpenAPI, cURL, Fogo collections, or a zip — the format is detected for you.</span>
      </div>
    </div>
  );
}
