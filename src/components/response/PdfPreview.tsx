import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Minus, Plus, Maximize2 } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";

/**
 * A PDF, rendered inside the response pane.
 *
 * Built on pdf.js (Apache-2.0). Pages scroll continuously and only the ones
 * near the viewport are drawn — a 500 page report costs the same per frame as
 * a one page invoice, which is the difference between a preview and a hang.
 *
 * The bytes are never modified. This component receives a copy and renders it;
 * Save As goes back to Rust for the original.
 */

/**
 * Loads pdf.js the first time a PDF actually arrives.
 *
 * It is a large module with a worker attached, and most sessions never open a
 * PDF at all — importing it at startup would cost every user the boot time for
 * a feature few of them use.
 *
 * The worker is bundled rather than fetched: the app has no network origin to
 * load one from, and a CDN would be both slower and a runtime dependency.
 */
let pdfjsPromise: Promise<typeof import("pdfjs-dist")> | null = null;

function loadPdfjs() {
  pdfjsPromise ??= import("pdfjs-dist").then((module) => {
    module.GlobalWorkerOptions.workerSrc = new URL(
      "pdfjs-dist/build/pdf.worker.min.mjs",
      import.meta.url,
    ).toString();
    return module;
  });
  return pdfjsPromise;
}

/** Pages this far outside the viewport are drawn ahead of being scrolled to. */
const OVERSCAN_PAGES = 1;

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4] as const;

/**
 * The zoom a report opens at.
 *
 * 125% rather than fit-width: a fitted A4 page in a half-height pane comes out
 * small enough that body text has to be zoomed before it can be read, so the
 * first action would always be the same one. Fit is still a click away.
 */
const DEFAULT_ZOOM = 1.25;

type Zoom = number | "fit-width";

interface PdfPreviewProps {
  bytes: Uint8Array;
  /** Shown above the pages. */
  filename: string;
  expanded: boolean;
  onToggleExpand: () => void;
}

export function PdfPreview({ bytes, filename, expanded, onToggleExpand }: PdfPreviewProps) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [current, setCurrent] = useState(1);
  const [zoom, setZoom] = useState<Zoom>(DEFAULT_ZOOM);
  const [containerWidth, setContainerWidth] = useState(0);

  const scrollerRef = useRef<HTMLDivElement>(null);

  // Loading is asynchronous and the component can unmount mid-flight, so every
  // step checks whether it is still the current document before touching state.
  useEffect(() => {
    let cancelled = false;
    let loaded: PDFDocumentProxy | null = null;
    let task: { promise: Promise<PDFDocumentProxy>; destroy: () => Promise<void> } | null = null;

    setDoc(null);
    setError(null);
    setCurrent(1);

    void loadPdfjs()
      .then((pdfjs) => {
        if (cancelled) return null;
        // pdf.js takes ownership of the buffer it is given, so it gets a copy —
        // otherwise Save As would later find a detached array.
        task = pdfjs.getDocument({ data: bytes.slice() });
        return task.promise;
      })
      .then((document) => {
        if (!document) return;
        if (cancelled) {
          void document.cleanup();
          return;
        }
        loaded = document;
        setDoc(document);
        setPageCount(document.numPages);
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        // A malformed PDF must not lose the response: the card below still
        // offers Save As and Open External.
        setError(cause instanceof Error ? cause.message : "The file could not be read.");
      });

    return () => {
      cancelled = true;
      void task?.destroy();
      // `destroy` on the task tears the worker transport down; the document
      // only needs its render caches released.
      void loaded?.cleanup();
    };
  }, [bytes]);

  // Fit-width has to follow the pane, which the user can drag at any time.
  useLayoutEffect(() => {
    const element = scrollerRef.current;
    if (!element) return;

    const measure = () => setContainerWidth(element.clientWidth);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [doc]);

  const zoomIn = () => {
    const base = typeof zoom === "number" ? zoom : 1;
    setZoom(ZOOM_STEPS.find((step) => step > base + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]);
  };

  const zoomOut = () => {
    const base = typeof zoom === "number" ? zoom : 1;
    const smaller = [...ZOOM_STEPS].reverse().find((step) => step < base - 0.001);
    setZoom(smaller ?? ZOOM_STEPS[0]);
  };

  const goToPage = (page: number) => {
    const target = Math.min(Math.max(1, page), pageCount);
    setCurrent(target);
    scrollerRef.current
      ?.querySelector(`[data-page="${target}"]`)
      ?.scrollIntoView({ block: "start" });
  };

  if (error) {
    return (
      <div className="pdf-failed">
        <p className="pdf-failed-title">Unable to preview this PDF</p>
        <p className="pdf-failed-hint">{error}</p>
        <p className="pdf-failed-hint">
          The response itself is intact — saving it writes exactly what the server sent.
        </p>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="pdf-loading">
        <span className="loading-bar" />
        <span className="loading-text">Rendering preview…</span>
      </div>
    );
  }

  const zoomLabel = zoom === "fit-width" ? "Fit" : `${Math.round(zoom * 100)}%`;

  return (
    <div className="pdf">
      <div className="pdf-toolbar">
        <span className="pdf-filename" title={filename}>
          {filename}
        </span>

        <div className="pdf-pager">
          <button
            className="pdf-btn"
            onClick={() => goToPage(current - 1)}
            disabled={current <= 1}
            title="Previous page"
            aria-label="Previous page"
          >
            <ChevronLeft size={13} />
          </button>
          <span className="pdf-page tabular" aria-live="polite">
            {current} / {pageCount}
          </span>
          <button
            className="pdf-btn"
            onClick={() => goToPage(current + 1)}
            disabled={current >= pageCount}
            title="Next page"
            aria-label="Next page"
          >
            <ChevronRight size={13} />
          </button>
        </div>

        <div className="pdf-zoom">
          <button className="pdf-btn" onClick={zoomOut} title="Zoom out" aria-label="Zoom out">
            <Minus size={13} />
          </button>
          {/* A toggle rather than a one-way switch: with 125% as the default,
              a button that only ever goes to Fit has no way back. */}
          <button
            className="pdf-zoom-label tabular"
            onClick={() => setZoom(zoom === "fit-width" ? DEFAULT_ZOOM : "fit-width")}
            title={zoom === "fit-width" ? "Back to 125%" : "Fit to width"}
          >
            {zoomLabel}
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

      <div className="pdf-scroller" ref={scrollerRef}>
        {Array.from({ length: pageCount }, (_, index) => (
          <PdfPage
            key={index + 1}
            doc={doc}
            pageNumber={index + 1}
            zoom={zoom}
            containerWidth={containerWidth}
            onVisible={setCurrent}
          />
        ))}
      </div>
    </div>
  );
}

/**
 * One page.
 *
 * Reserves its own height as soon as its size is known, so the scrollbar is
 * correct before anything is drawn, and only paints when it comes near the
 * viewport.
 */
function PdfPage({
  doc,
  pageNumber,
  zoom,
  containerWidth,
  onVisible,
}: {
  doc: PDFDocumentProxy;
  pageNumber: number;
  zoom: Zoom;
  containerWidth: number;
  onVisible: (page: number) => void;
}) {
  const holderRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [near, setNear] = useState(pageNumber <= 1 + OVERSCAN_PAGES);

  /** The scale that turns the page's own size into the size on screen. */
  const scaleFor = useCallback(
    (viewportWidth: number) => {
      if (zoom !== "fit-width") return zoom;
      if (containerWidth <= 0) return 1;
      // Room for the page's margin and the scrollbar.
      return Math.max(0.1, (containerWidth - 48) / viewportWidth);
    },
    [zoom, containerWidth],
  );

  // Watch for the page approaching the viewport, and report which page is in
  // view so the pager stays honest while scrolling.
  useEffect(() => {
    const element = holderRef.current;
    if (!element) return;

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setNear(true);
            if (entry.intersectionRatio > 0.5) onVisible(pageNumber);
          }
        }
      },
      {
        // A page is "near" a full viewport before it arrives, which is enough
        // time to render without the user seeing a blank.
        root: element.closest(".pdf-scroller"),
        rootMargin: `${OVERSCAN_PAGES * 100}% 0px`,
        threshold: [0, 0.51],
      },
    );

    observer.observe(element);
    return () => observer.disconnect();
  }, [pageNumber, onVisible]);

  // Measure first: the height must be right even before the page is drawn.
  useEffect(() => {
    let cancelled = false;
    void doc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const base = page.getViewport({ scale: 1 });
      const scale = scaleFor(base.width);
      const scaled = page.getViewport({ scale });
      setSize({ width: scaled.width, height: scaled.height });
    });
    return () => {
      cancelled = true;
    };
  }, [doc, pageNumber, scaleFor]);

  // Draw, but only when near and only at the current scale.
  useEffect(() => {
    if (!near || !size) return;

    let cancelled = false;
    let task: { cancel: () => void } | null = null;

    void doc.getPage(pageNumber).then((page) => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      const context = canvas?.getContext("2d");
      if (!canvas || !context) return;

      const base = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: scaleFor(base.width) });

      // Render at device resolution so text is not blurry on a HiDPI screen,
      // while CSS keeps the element at its logical size.
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(viewport.width * ratio);
      canvas.height = Math.floor(viewport.height * ratio);
      canvas.style.width = `${viewport.width}px`;
      canvas.style.height = `${viewport.height}px`;

      const render = page.render({
        canvas,
        canvasContext: context,
        viewport,
        transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0],
      });
      task = render;

      render.promise.catch(() => {
        // Cancelled by a zoom or a scroll; the next pass draws it.
      });
    });

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [doc, pageNumber, near, size, scaleFor]);

  return (
    <div
      className="pdf-page-holder"
      ref={holderRef}
      data-page={pageNumber}
      style={size ? { width: size.width, height: size.height } : undefined}
    >
      {near && <canvas ref={canvasRef} className="pdf-canvas" />}
    </div>
  );
}
