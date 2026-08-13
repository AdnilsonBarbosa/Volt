import { useEffect, useMemo, useRef, useState } from "react";
import { EditorView, keymap, lineNumbers, highlightActiveLine } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { json } from "@codemirror/lang-json";
import { defaultKeymap, indentWithTab } from "@codemirror/commands";
import { indentUnit } from "@codemirror/language";
import { jsonHighlighter } from "./jsonDecorations";
import { linter, lintGutter, type Diagnostic } from "@codemirror/lint";
import { checkJsonWithVariables } from "../../core/variables/jsonWithVariables";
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

// Colouring comes from `jsonDecorations`, not from the parse tree: a body with
// `{{variables}}` in it does not parse, and everything after the first one
// would lose its colour while the variable itself turned red.

/**
 * JSON linting that understands `{{variables}}`.
 *
 * A body is written before its variables are resolved, so `"id": {{id}}` is
 * both routine and not valid JSON. The stock linter stops at the first brace
 * of the placeholder and reports a missing `}` — an error about a character
 * the author typed on purpose. This one validates the body as it will be once
 * resolved, and still reports everything genuinely wrong with it.
 */
const variableAwareLinter = (view: EditorView): Diagnostic[] => {
  const problem = checkJsonWithVariables(view.state.doc.toString());
  if (!problem) return [];

  const length = view.state.doc.length;
  // V8 omits the offset for short documents; the end of the text is the least
  // misleading place to point when it does.
  const from = Math.max(0, Math.min(problem.position < 0 ? length - 1 : problem.position, length - 1));

  return [
    { from, to: Math.min(from + 1, length), severity: "error", message: problem.message },
  ];
};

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
        // Kept for indentation, bracket matching and folding, all of which
        // cope with a tree full of errors. Only the colouring is taken away.
        json(),
        jsonTheme,
        jsonHighlighter,
        lintGutter(),
        linter(variableAwareLinter, { delay: 300 }),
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
            const text = update.state.doc.toString();
            onChangeRef.current(text);
            onValidationRef.current?.(checkJsonWithVariables(text) === null);
          }
        }),
      ],
    });

    const view = new EditorView({ state, parent: containerRef.current });
    view.dispatch({ effects: setVariableStatus.of({ known }) });
    viewRef.current = view;

    // Report on what is already there. Without this a tab opened on a broken
    // body shows no warning until the first keystroke.
    onValidationRef.current?.(checkJsonWithVariables(value) === null);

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
