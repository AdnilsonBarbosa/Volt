import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { lineStates, tokenizeLine, type CodeLanguage, type LineState } from "../../core/highlight";

/** Must match `--code-line-h` in app.css. */
export const CODE_LINE_HEIGHT = 19;
const OVERSCAN = 12;

interface VirtualCodeViewProps {
  text: string;
  /** How to colour it. `text` renders as plain monospace. */
  language?: CodeLanguage;
  wrap?: boolean;
  /**
   * Right-click on a token, reported as its character offset in `text`.
   *
   * The offset is the token's first character rather than the exact pixel the
   * pointer was over. That is deliberate: it needs no caret API, behaves the
   * same in every engine, and a token is the unit a user means anyway.
   *
   * Not called in wrapped mode, which renders one `<pre>` with no tokens.
   */
  onTokenContextMenu?: (offset: number, event: React.MouseEvent) => void;
}

/**
 * Renders large text bodies without freezing the UI.
 *
 * Only the visible slice of lines is turned into DOM nodes, and only that slice
 * is tokenised — so a 20 MB response costs the same per frame as a 2 KB one.
 * Tokens become React elements rather than raw HTML, so response content can
 * never be injected into the document.
 */
export function VirtualCodeView({
  text,
  language = "text",
  wrap = false,
  onTokenContextMenu,
}: VirtualCodeViewProps) {
  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(400);

  const lines = useMemo(() => text.split("\n"), [text]);

  // Strings and block comments cross lines, so a line cannot be tokenised
  // without knowing what the one before it left open. Computed once per
  // change; JSON and plain text need none of it and pay nothing.
  const states = useMemo(() => lineStates(lines, language), [lines, language]);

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

  /** Turns a right-click into an offset in `text`. */
  const handleContextMenu = (event: React.MouseEvent) => {
    if (!onTokenContextMenu) return;

    const target = event.target as HTMLElement;
    const lineEl = target.closest<HTMLElement>("[data-line]");
    if (!lineEl) return;

    const lineIndex = Number(lineEl.dataset.line);
    if (!Number.isInteger(lineIndex) || lineIndex < 0 || lineIndex >= lines.length) return;

    // Clicking punctuation or indentation lands on no token; the line's start
    // is still inside the enclosing value, so the menu stays useful.
    const tokenEl = target.closest<HTMLElement>("[data-off]");
    const within = tokenEl ? Number(tokenEl.dataset.off) : 0;

    // Line starts are summed on demand — once per click, never per frame.
    let base = 0;
    for (let i = 0; i < lineIndex; i += 1) base += lines[i].length + 1;

    onTokenContextMenu(base + within, event);
  };

  return (
    <div
      className="code-view"
      ref={scrollerRef}
      onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      onContextMenu={handleContextMenu}
    >
      <div className="code-canvas" style={{ height: lines.length * CODE_LINE_HEIGHT }}>
        <div
          className="code-window"
          style={{ transform: `translateY(${first * CODE_LINE_HEIGHT}px)` }}
        >
          {slice.map((line, i) => (
            <div className="code-line" key={first + i} data-line={first + i}>
              <span className="code-gutter" style={{ width: gutterWidth }}>
                {first + i + 1}
              </span>
              <span className="code-text">
                <HighlightedLine
                  text={line}
                  language={language}
                  state={states[first + i] ?? null}
                />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/**
 * One line, painted.
 *
 * Tokens become React elements rather than HTML, so nothing in a response or a
 * generated snippet can be injected into the document.
 *
 * `data-off` carries each token's offset within the line. Combined with the
 * line index it gives an offset into the whole document, which is what
 * resolves a right-click to a JSON path in the response viewer.
 */
function HighlightedLine({
  text,
  language,
  state,
}: {
  text: string;
  language: CodeLanguage;
  state: LineState;
}) {
  const parts = useMemo(() => {
    const { tokens } = tokenizeLine(text, language, state);
    if (tokens.length === 0) return text;

    const out: React.ReactNode[] = [];
    let cursor = 0;

    tokens.forEach((token, index) => {
      if (token.start > cursor) out.push(text.slice(cursor, token.start));
      out.push(
        <span className={`jk-${token.kind}`} key={index} data-off={token.start}>
          {text.slice(token.start, token.end)}
        </span>,
      );
      cursor = token.end;
    });

    if (cursor < text.length) out.push(text.slice(cursor));
    return out;
  }, [text, language, state]);

  return <>{parts}</>;
}
