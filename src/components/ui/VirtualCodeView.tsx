import { useLayoutEffect, useMemo, useRef, useState } from "react";

/** Must match `--code-line-h` in app.css. */
export const CODE_LINE_HEIGHT = 19;
const OVERSCAN = 12;

interface VirtualCodeViewProps {
  text: string;
  /** Tokenise as JSON. Anything else renders as plain monospace text. */
  language?: "json" | "text";
  wrap?: boolean;
}

/**
 * Renders large text bodies without freezing the UI.
 *
 * Only the visible slice of lines is turned into DOM nodes, and only that slice
 * is tokenised — so a 20 MB response costs the same per frame as a 2 KB one.
 * Tokens become React elements rather than raw HTML, so response content can
 * never be injected into the document.
 */
export function VirtualCodeView({ text, language = "text", wrap = false }: VirtualCodeViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);

  const lines = useMemo(() => text.split("\n"), [text]);

  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;

    const measure = () => setViewportHeight(el.clientHeight);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Wrapping makes line heights variable, which fixed-height virtualisation
  // cannot model. Long bodies therefore stay unwrapped.
  if (wrap) {
    return (
      <div className="code-view code-view-wrap" ref={scrollerRef}>
        <pre className="code-pre">{text}</pre>
      </div>
    );
  }

  const first = Math.max(0, Math.floor(scrollTop / CODE_LINE_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(viewportHeight / CODE_LINE_HEIGHT) + OVERSCAN * 2;
  const last = Math.min(lines.length, first + visibleCount);
  const slice = lines.slice(first, last);

  const gutterWidth = `${String(lines.length).length + 1}ch`;

  return (
    <div
      className="code-view"
      ref={scrollerRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
    >
      <div className="code-canvas" style={{ height: lines.length * CODE_LINE_HEIGHT }}>
        <div
          className="code-window"
          style={{ transform: `translateY(${first * CODE_LINE_HEIGHT}px)` }}
        >
          {slice.map((line, i) => (
            <div className="code-line" key={first + i}>
              <span className="code-gutter" style={{ width: gutterWidth }}>
                {first + i + 1}
              </span>
              <span className="code-text">
                {language === "json" ? <JsonLine text={line} /> : line}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * Line-local JSON tokeniser. Strings are matched whole (escapes included) so a
 * quote inside a value never desynchronises the rest of the line.
 */
const JSON_TOKEN =
  /("(?:\\.|[^"\\])*")(\s*:)?|\b(true|false|null)\b|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g;

function JsonLine({ text }: { text: string }) {
  const parts = useMemo(() => {
    const out: React.ReactNode[] = [];
    let lastIndex = 0;
    let key = 0;

    JSON_TOKEN.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = JSON_TOKEN.exec(text)) !== null) {
      if (match.index > lastIndex) {
        out.push(text.slice(lastIndex, match.index));
      }

      const [full, str, colon, literal, num] = match;
      if (str !== undefined) {
        out.push(
          <span className={colon ? "jk-key" : "jk-str"} key={key++}>
            {str}
          </span>,
        );
        if (colon) out.push(colon);
      } else if (literal !== undefined) {
        out.push(
          <span className={literal === "null" ? "jk-null" : "jk-bool"} key={key++}>
            {literal}
          </span>,
        );
      } else if (num !== undefined) {
        out.push(
          <span className="jk-num" key={key++}>
            {num}
          </span>,
        );
      }

      lastIndex = match.index + full.length;
    }

    if (lastIndex < text.length) out.push(text.slice(lastIndex));
    return out;
  }, [text]);

  return <>{parts}</>;
}
