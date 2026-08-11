import { useEffect, useMemo, useState } from "react";
import { Minus, Plus, Maximize2 } from "lucide-react";

/**
 * An image response, shown in the pane.
 *
 * The bytes go into an object URL rather than a data URL: a 20 MB screenshot
 * as base64 would be a 27 MB string held in memory for as long as the tab is
 * open, and the browser can stream from a blob.
 */

const ZOOM_STEPS = [0.25, 0.5, 1, 1.5, 2, 4] as const;

type Zoom = number | "fit";

export function ImagePreview({
  bytes,
  contentType,
  filename,
  expanded,
  onToggleExpand,
}: {
  bytes: Uint8Array;
  contentType: string | null;
  filename: string;
  expanded: boolean;
  onToggleExpand: () => void;
}) {
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [failed, setFailed] = useState(false);

  const url = useMemo(() => {
    const type = (contentType ?? "").split(";")[0].trim() || "application/octet-stream";
    // A fresh copy: the caller's array must stay valid for Save As.
    return URL.createObjectURL(new Blob([bytes.slice()], { type }));
  }, [bytes, contentType]);

  // Object URLs are held by the document until revoked; not doing so is a leak
  // that grows with every request.
  useEffect(() => () => URL.revokeObjectURL(url), [url]);

  const zoomIn = () => {
    const base = typeof zoom === "number" ? zoom : 1;
    setZoom(ZOOM_STEPS.find((step) => step > base + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  };

  const zoomOut = () => {
    const base = typeof zoom === "number" ? zoom : 1;
    setZoom([...ZOOM_STEPS].reverse().find((step) => step < base - 0.001) ?? ZOOM_STEPS[0]);
  };

  if (failed) {
    return (
      <div className="pdf-failed">
        <p className="pdf-failed-title">Unable to preview this image</p>
        <p className="pdf-failed-hint">
          The response itself is intact — saving it writes exactly what the server sent.
        </p>
      </div>
    );
  }

  return (
    <div className="imgview">
      <div className="pdf-toolbar">
        <span className="pdf-filename" title={filename}>
          {filename}
        </span>

        {size && (
          <span className="imgview-size tabular">
            {size.width} × {size.height}
          </span>
        )}

        <div className="pdf-zoom">
          <button className="pdf-btn" onClick={zoomOut} title="Zoom out" aria-label="Zoom out">
            <Minus size={13} />
          </button>
          <button
            className="pdf-zoom-label tabular"
            onClick={() => setZoom("fit")}
            title="Fit to the pane"
          >
            {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <button className="pdf-btn" onClick={zoomIn} title="Zoom in" aria-label="Zoom in">
            <Plus size={13} />
          </button>
        </div>

        <button
          className={`pdf-btn ${expanded ? "pdf-btn-active" : ""}`}
          onClick={onToggleExpand}
          title={expanded ? "Back to the split view (Esc)" : "Expand the preview"}
          aria-label={expanded ? "Collapse preview" : "Expand preview"}
          aria-pressed={expanded}
        >
          <Maximize2 size={13} />
        </button>
      </div>

      <div className={`imgview-stage ${zoom === "fit" ? "imgview-stage-fit" : ""}`}>
        <img
          src={url}
          alt={filename}
          className="imgview-img"
          style={
            zoom === "fit"
              ? undefined
              : size
                ? { width: size.width * zoom, height: size.height * zoom, maxWidth: "none" }
                : undefined
          }
          onLoad={(e) =>
            setSize({
              width: e.currentTarget.naturalWidth,
              height: e.currentTarget.naturalHeight,
            })
          }
          onError={() => setFailed(true)}
        />
      </div>
    </div>
  );
}
