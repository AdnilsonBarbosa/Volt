import { useEffect, useRef, useState } from "react";

/**
 * Window-wide file drop.
 *
 * Import used to live only inside its dialog, which meant a collection file
 * dropped on the request editor or the sidebar did nothing. The listeners sit
 * on `window` so any surface in Fogo can receive the files; `dragover` has to
 * be cancelled or the browser will refuse the drop.
 *
 * Text drags (selected URL, a header value) are ignored — only a real file
 * list counts, so rearranging tabs or dragging inside CodeMirror cannot open
 * the importer.
 */
export function useFileDrop(onFiles: (files: File[]) => void, enabled = true): boolean {
  const [hovering, setHovering] = useState(false);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  const depth = useRef(0);

  useEffect(() => {
    if (!enabled) {
      depth.current = 0;
      setHovering(false);
      return;
    }

    const onEnter = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current += 1;
      setHovering(true);
    };

    const onOver = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    };

    const onLeave = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setHovering(false);
    };

    const onDrop = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth.current = 0;
      setHovering(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      if (files.length > 0) onFilesRef.current(files);
    };

    window.addEventListener("dragenter", onEnter);
    window.addEventListener("dragover", onOver);
    window.addEventListener("dragleave", onLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragenter", onEnter);
      window.removeEventListener("dragover", onOver);
      window.removeEventListener("dragleave", onLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [enabled]);

  return hovering;
}

function isFileDrag(event: DragEvent): boolean {
  const types = event.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}
