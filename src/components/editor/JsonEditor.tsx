import { useEffect, useMemo, useRef, useState } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { json, jsonParseLinter } from "@codemirror/lang-json";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { syntaxHighlighting, defaultHighlightStyle, indentUnit } from "@codemirror/language";
import { linter, lintGutter } from "@codemirror/lint";
import {
  setVariableStatus,
  variableClickHandler,
  variableHighlighter,
  variableStatusField,
} from "./variableDecorations";
import { variableNames } from "../../core/variables/scan";
import { useVariableSources } from "../../hooks/useVariableSources";
import { VariablePopover, type PopoverAnchor } from "../variables/VariablePopover";

const jsonTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      fontSize: "var(--code-font-size, 12.5px)",
      backgroundColor: "transparent",
    },
    ".cm-scroller": {
      fontFamily: "var(--font-mono)",
      lineHeight: "1.6",
    },
    ".cm-content": {
      padding: "8px 0",
    },
    ".cm-line": {
      padding: "0 12px",
    },
    ".cm-activeLine": {
      backgroundColor: "var(--surface-hover)",
    },
    ".cm-gutters": {
      backgroundColor: "transparent",
      color: "var(--text-faint)",
      borderRight: "none",
      fontSize: "11px",
      paddingLeft: "6px",
    },
    ".cm-activeLineGutter": {
      backgroundColor: "var(--surface-hover)",
      color: "var(--text-muted)",
    },
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
      backgroundColor: "var(--accent-soft)",
    },
    ".cm-cursor": {
      borderLeftColor: "var(--accent)",
    },
    ".cm-matchingBracket": {
      backgroundColor: "var(--accent-soft)",
      outline: "1px solid var(--accent-line)",
    },
  },
  { dark: true },
);

const jsonHighlight = syntaxHighlighting(defaultHighlightStyle, { fallback: true });

interface JsonEditorProps {
  value: string;
  onChange: (value: string) => void;
  readOnly?: boolean;
  onValidation?: (valid: boolean) => void;
}

export function JsonEditor({ value, onChange, readOnly, onValidation }: JsonEditorProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);

  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onValidationRef = useRef(onValidation);
  onValidationRef.current = onValidation;

  const sources = useVariableSources();
  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);

  // Which names resolve right now, for the decorations.
  const known = useMemo(() => new Set(variableNames(sources)), [sources]);

  useEffect(() => {
    if (!containerRef.current) return;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLine(),
        json(),
        jsonTheme,
        jsonHighlight,
        lintGutter(),
        linter(jsonParseLinter(), { delay: 300 }),
        indentUnit.of("  "),
        EditorView.lineWrapping,
        EditorState.readOnly.of(!!readOnly),
        variableStatusField,
        variableHighlighter,
        variableClickHandler((name, rect) =>
          setAnchor({ name, rect: { left: rect.left, top: rect.top, bottom: rect.bottom } }),
        ),
        keymap.of([indentWithTab, ...defaultKeymap]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
            try {
              JSON.parse(update.state.doc.toString());
              onValidationRef.current?.(true);
            } catch {
              onValidationRef.current?.(false);
            }
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: containerRef.current });
    view.dispatch({ effects: setVariableStatus.of({ known }) });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Repaint when the environment changes, or a capture lands.
  useEffect(() => {
    viewRef.current?.dispatch({ effects: setVariableStatus.of({ known }) });
  }, [known]);

  // Sync external value -> editor when not focused (e.g. after Format)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (!view.hasFocus && value !== view.state.doc.toString()) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
      });
    }
  }, [value]);

  return (
    <>
      <div ref={containerRef} className="json-editor" />
      {anchor && <VariablePopover anchor={anchor} onClose={() => setAnchor(null)} />}
    </>
  );
}
