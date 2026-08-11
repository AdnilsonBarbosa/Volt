/**
 * Highlighting `{{variables}}` inside the body editor.
 *
 * A CodeMirror decoration rather than an overlay: the editor already owns text
 * layout, and asking it to mark ranges is both correct and cheap. Only the
 * visible viewport is scanned, so a large body costs the same per keystroke as
 * a small one.
 */
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { StateEffect, StateField } from "@codemirror/state";
import { VARIABLE_PATTERN } from "../../core/variables/scan";

/** What the plugin needs to know to colour a name; supplied by React. */
export interface VariableStatus {
  /** Names that currently resolve. */
  known: Set<string>;
}

/** Replaces the status the decorations are drawn from. */
export const setVariableStatus = StateEffect.define<VariableStatus>();

export const variableStatusField = StateField.define<VariableStatus>({
  create: () => ({ known: new Set<string>() }),
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setVariableStatus)) return effect.value;
    }
    return value;
  },
});

/** Fired when a variable in the body is clicked. */
export const variableClicked = StateEffect.define<{ name: string; rect: DOMRect }>();

const resolvedMark = Decoration.mark({ class: "cm-variable" });
const missingMark = Decoration.mark({ class: "cm-variable cm-variable-missing" });

function buildDecorations(view: EditorView): DecorationSet {
  const { known } = view.state.field(variableStatusField);
  const ranges = [];

  // Only what is on screen: a 5 MB body must not be rescanned per keystroke.
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    VARIABLE_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;

    while ((match = VARIABLE_PATTERN.exec(text)) !== null) {
      const start = from + match.index;
      const end = start + match[0].length;
      ranges.push((known.has(match[1]) ? resolvedMark : missingMark).range(start, end));
    }
  }

  return Decoration.set(ranges, true);
}

export const variableHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      const statusChanged = update.transactions.some((t) =>
        t.effects.some((e) => e.is(setVariableStatus)),
      );
      if (update.docChanged || update.viewportChanged || statusChanged) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/**
 * Turns a click on a highlighted range into a callback.
 *
 * Reads the name from the document rather than the DOM, so a decoration split
 * across lines still yields the whole `{{name}}`.
 */
export function variableClickHandler(onClick: (name: string, rect: DOMRect) => void) {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      const target = event.target as HTMLElement | null;
      if (!target?.classList.contains("cm-variable")) return false;

      const position = view.posAtDOM(target);
      const line = view.state.doc.lineAt(position);
      const text = line.text;

      VARIABLE_PATTERN.lastIndex = 0;
      let match: RegExpExecArray | null;
      const column = position - line.from;

      while ((match = VARIABLE_PATTERN.exec(text)) !== null) {
        if (column >= match.index && column <= match.index + match[0].length) {
          event.preventDefault();
          onClick(match[1], target.getBoundingClientRect());
          return true;
        }
      }

      return false;
    },
  });
}
