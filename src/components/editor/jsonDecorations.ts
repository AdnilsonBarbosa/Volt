/**
 * Colouring the body editor without a JSON parser.
 *
 * CodeMirror's JSON language colours from its parse tree, and a body written
 * before its variables are resolved does not parse:
 *
 * ```json
 * { "idEntrevista": {{idEntrevista}}, "tipo": "PEPE" }
 * ```
 *
 * `lezer-json` produces an error node at the `{{` and **another for every
 * token after it** — the tree never recovers. Everything past the first
 * variable loses its node type and so loses its colour, and the error nodes
 * themselves are painted red. That is the white-and-red body: not a theme
 * problem, a parser that was handed something it cannot read.
 *
 * So the colours come from `core/highlight` instead, which tokenises a line at
 * a time with a regular expression and has no opinion about whether the
 * document as a whole is valid. A variable is simply not a token it matches,
 * and `variableHighlighter` decorates those separately — a `{{token}}` inside
 * a string ends up as a chip inside a green string, which is exactly right.
 *
 * The JSON language stays in the editor: it still supplies indentation,
 * bracket matching and folding, all of which cope with a broken tree. Only the
 * colouring is taken away from it.
 */
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import type { Range } from "@codemirror/state";
import { tokenizeLine, type TokenKind } from "../../core/highlight";

/** One mark per kind, built once — a `Decoration.mark` is immutable. */
const MARKS: Record<TokenKind, Decoration> = {
  key: Decoration.mark({ class: "jk-key" }),
  str: Decoration.mark({ class: "jk-str" }),
  num: Decoration.mark({ class: "jk-num" }),
  bool: Decoration.mark({ class: "jk-bool" }),
  null: Decoration.mark({ class: "jk-null" }),
  comment: Decoration.mark({ class: "jk-comment" }),
  kw: Decoration.mark({ class: "jk-kw" }),
  flag: Decoration.mark({ class: "jk-flag" }),
  punc: Decoration.mark({ class: "jk-punc" }),
};

function buildDecorations(view: EditorView): DecorationSet {
  const ranges: Range<Decoration>[] = [];

  // Only what is on screen. A large body must not be retokenised per keystroke.
  for (const { from, to } of view.visibleRanges) {
    let pos = from;

    while (pos <= to) {
      const line = view.state.doc.lineAt(pos);

      // JSON strings cannot span lines, so no state is carried between them.
      for (const token of tokenizeLine(line.text, "json").tokens) {
        ranges.push(MARKS[token.kind].range(line.from + token.start, line.from + token.end));
      }

      if (line.to >= view.state.doc.length) break;
      pos = line.to + 1;
    }
  }

  return Decoration.set(ranges, true);
}

export const jsonHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = buildDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
