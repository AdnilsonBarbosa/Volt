import { useEffect, useState } from "react";
import { Download, ExternalLink, FileText } from "lucide-react";
import { openPath } from "@tauri-apps/plugin-opener";
import { Button } from "../ui/Button";
import { PdfPreview } from "./PdfPreview";
import { ImagePreview } from "./ImagePreview";
import { notify } from "../../core/notify";
import { formatBytes } from "../../core/utils";
import {
  describeContentType,
  responseBytes,
  saveResponse,
  suggestedFilename,
  type BodyKind,
} from "../../core/binary";

/**
 * A response that is not text.
 *
 * Fetches the bytes from Rust once, hands them to whichever viewer fits, and
 * keeps Save As and Open External available whether or not the preview
 * succeeded — a report that will not render is still a file worth keeping.
 */

interface BinaryResponseProps {
  requestId: string;
  kind: BodyKind;
  contentType: string | null;
  filename: string | null;
  url: string;
  byteCount: number;
  expanded: boolean;
  onToggleExpand: () => void;
}

export function BinaryResponse({
  requestId,
  kind,
  contentType,
  filename,
  url,
  byteCount,
  expanded,
  onToggleExpand,
}: BinaryResponseProps) {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [gone, setGone] = useState(false);
  const [saving, setSaving] = useState(false);

  const name = suggestedFilename(filename, url, kind);

  useEffect(() => {
    let cancelled = false;
    setBytes(null);
    setGone(false);

    void responseBytes(requestId).then((loaded) => {
      if (cancelled) return;
      if (loaded) setBytes(loaded);
      else setGone(true);
    });

    return () => {
      cancelled = true;
    };
  }, [requestId]);

  const onSave = async () => {
    setSaving(true);
    try {
      const outcome = await saveResponse(requestId, name);
      if (outcome.path) {
        notify(`Saved ${formatBytes(outcome.bytes)} to ${outcome.path}`, "success");
      }
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "The file could not be saved.", "error");
    } finally {
      setSaving(false);
    }
  };

  /**
   * Opens the file in whatever the system uses for it.
   *
   * There is nothing on disk yet, so this saves first — asking where, because
   * writing to a temporary folder behind the user's back is not this app's
   * decision to make.
   */
  const onOpenExternal = async () => {
    try {
      const outcome = await saveResponse(requestId, name);
      if (!outcome.path) return;
      await openPath(outcome.path);
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : "The file could not be opened.", "error");
    }
  };

  const actions = (
    <div className="binres-actions">
      <Button size="sm" onClick={() => void onOpenExternal()} disabled={gone}>
        <ExternalLink size={13} />
        Open External
      </Button>
      <Button size="sm" variant="primary" onClick={() => void onSave()} disabled={gone || saving}>
        <Download size={13} />
        Save As
      </Button>
    </div>
  );

  if (gone) {
    return (
      <div className="binres">
        <div className="binres-card">
          <FileText size={20} />
          <p className="binres-title">This response is no longer held</p>
          <p className="binres-hint">
            Volt keeps only the most recent few binary responses in memory. Send the request again
            to see it.
          </p>
        </div>
      </div>
    );
  }

  if (!bytes) {
    return (
      <div className="pdf-loading">
        <span className="loading-bar" />
        <span className="loading-text">Receiving {kind === "pdf" ? "PDF" : "file"}…</span>
      </div>
    );
  }

  if (kind === "pdf") {
    return (
      <div className="binres">
        <PdfPreview
          bytes={bytes}
          filename={name}
          expanded={expanded}
          onToggleExpand={onToggleExpand}
        />
        {actions}
      </div>
    );
  }

  if (kind === "image") {
    return (
      <div className="binres">
        <ImagePreview
          bytes={bytes}
          contentType={contentType}
          filename={name}
          expanded={expanded}
          onToggleExpand={onToggleExpand}
        />
        {actions}
      </div>
    );
  }

  // Anything else: named, sized and saveable. Rendering a spreadsheet or an
  // archive in here would be a worse version of the tool the user already has.
  return (
    <div className="binres">
      <div className="binres-card">
        <FileText size={20} />
        <p className="binres-title">{name}</p>
        <p className="binres-hint">
          {describeContentType(contentType)} · {formatBytes(byteCount)}
        </p>
        {actions}
      </div>
    </div>
  );
}
