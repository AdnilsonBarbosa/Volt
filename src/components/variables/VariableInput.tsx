import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Lock, Plus } from "lucide-react";
import {
  applyCompletion,
  filterNames,
  lookupVariable,
  openBraceAt,
  segmentText,
  variableNames,
  type LookupSources,
  type VariableState,
} from "../../core/variables/scan";
import { useVariableSources } from "../../hooks/useVariableSources";
import { VariablePopover, type PopoverAnchor } from "./VariablePopover";
import { SECRET_MASK } from "../../store/libraryStore";

/**
 * A text field that shows `{{variables}}` as chips without changing the text.
 *
 * A real `<input>` does the editing, so the caret, selection, clipboard and
 * undo all behave exactly as the platform expects — the thing a
 * div-full-of-buttons implementation always breaks. A highlight layer sits on
 * top of it, painted from the same string and scrolled in step, showing the
 * chips. Only the chips take pointer events; everything else falls through to
 * the input beneath.
 *
 * The value is never rewritten: `{{baseUrl}}/pedido/{{id}}` is what is stored
 * and what is sent. Resolution happens at send time, in Rust.
 */

interface VariableInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  ariaLabel?: string;
  onKeyDown?: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  onPaste?: (event: React.ClipboardEvent<HTMLInputElement>) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  autoComplete?: string;
  spellCheck?: boolean;
  list?: string;
  /**
   * `password` masks the value and suppresses the highlight layer — an overlay
   * would show the very characters the mask exists to hide. The element itself
   * stays the same one either way, so flipping this mid-typing never costs the
   * user their focus or their caret.
   */
  type?: "text" | "password";
}

/** Longest text that gets a highlight layer. */
const HIGHLIGHT_LIMIT = 20_000;

export function VariableInput({
  value,
  onChange,
  placeholder,
  className = "",
  ariaLabel,
  onKeyDown,
  onPaste,
  inputRef,
  autoComplete = "off",
  spellCheck = false,
  list,
  type = "text",
}: VariableInputProps) {
  const sources = useVariableSources();

  const ownRef = useRef<HTMLInputElement>(null);
  const ref = inputRef ?? ownRef;
  const overlayRef = useRef<HTMLDivElement>(null);

  const [anchor, setAnchor] = useState<PopoverAnchor | null>(null);
  const [suggestions, setSuggestions] = useState<{ names: string[]; query: string } | null>(null);
  const [highlighted, setHighlighted] = useState(0);

  // Cheap enough to redo per keystroke for a field; the guard is for a body
  // pasted in as one enormous line.
  const segments = useMemo(
    () => (type === "password" || value.length > HIGHLIGHT_LIMIT ? null : segmentText(value)),
    [value, type],
  );

  const names = useMemo(() => variableNames(sources), [sources]);

  /** The overlay must scroll exactly with the input or the chips drift. */
  const syncScroll = () => {
    if (overlayRef.current && ref.current) {
      overlayRef.current.scrollLeft = ref.current.scrollLeft;
    }
  };

  useLayoutEffect(syncScroll, [value]);

  /**
   * The pending close from `onBlur`.
   *
   * Held so it can be cancelled: a field unmounted inside those 120ms — a tab
   * closed, a dialog dismissed — otherwise leaves a timer that wakes up and
   * sets state on a component that is gone.
   */
  const closeTimer = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    };
  }, []);

  const closeSuggestions = () => {
    setSuggestions(null);
    setHighlighted(0);
  };

  /** Closes on blur, but not before a click on a suggestion can land. */
  const closeSuggestionsSoon = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      closeSuggestions();
    }, 120);
  };

  /** Recomputes the suggestion list from the caret position. */
  const refreshSuggestions = (text: string, caret: number | null) => {
    if (caret === null) return closeSuggestions();

    const brace = openBraceAt(text, caret);
    if (!brace) return closeSuggestions();

    setSuggestions({ names: filterNames(names, brace.query), query: brace.query });
    setHighlighted(0);
  };

  const accept = (name: string) => {
    const input = ref.current;
    const caret = input?.selectionStart ?? value.length;
    const brace = openBraceAt(value, caret);
    if (!brace) return closeSuggestions();

    const next = applyCompletion(value, caret, brace, name);
    onChange(next.text);
    closeSuggestions();

    // Put the caret after the inserted variable, once React has painted.
    requestAnimationFrame(() => {
      input?.focus();
      input?.setSelectionRange(next.caret, next.caret);
    });
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (suggestions && suggestions.names.length + 1 > 0) {
      // The list ends with "Create …" when the typed name is new, so the
      // navigable count is one more than the matches.
      const canCreate = suggestions.query !== "" && !names.includes(suggestions.query);
      const count = suggestions.names.length + (canCreate ? 1 : 0);

      if (count > 0) {
        switch (event.key) {
          case "ArrowDown":
            event.preventDefault();
            setHighlighted((i) => (i + 1) % count);
            return;
          case "ArrowUp":
            event.preventDefault();
            setHighlighted((i) => (i - 1 + count) % count);
            return;
          case "Enter":
          case "Tab": {
            event.preventDefault();
            const chosen = suggestions.names[highlighted];
            accept(chosen ?? suggestions.query);
            return;
          }
          case "Escape":
            event.preventDefault();
            closeSuggestions();
            return;
        }
      }
    }

    onKeyDown?.(event);
  };

  const openPopover = (name: string, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    setAnchor({ name, rect: { left: rect.left, top: rect.top, bottom: rect.bottom } });
    closeSuggestions();
  };

  const canCreate =
    suggestions !== null && suggestions.query !== "" && !names.includes(suggestions.query);

  return (
    <div className={`vinput ${className}`}>
      {segments && (
        <div className="vinput-layer" ref={overlayRef}>
          {segments.map((segment, index) =>
            segment.kind === "text" ? (
              // The input already carries this text for assistive technology;
              // repeating it here would read every field twice.
              <span key={index} aria-hidden>
                {segment.text}
              </span>
            ) : (
              <Chip
                key={index}
                name={segment.name}
                text={segment.text}
                sources={sources}
                onOpen={openPopover}
              />
            ),
          )}
          {/* Trailing space keeps a chip at the very end from being clipped. */}
          <span aria-hidden> </span>
        </div>
      )}

      <input
        ref={ref}
        // Without a layer above it there is nothing to see through, so the
        // field paints its own text.
        className={`vinput-field ${segments ? "" : "vinput-field-plain"}`}
        type={type}
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel}
        spellCheck={spellCheck}
        autoComplete={autoComplete}
        list={list}
        onChange={(e) => {
          onChange(e.target.value);
          refreshSuggestions(e.target.value, e.target.selectionStart);
        }}
        onKeyUp={(e) => {
          // Arrow keys and clicks move the caret without changing the text.
          if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") {
            refreshSuggestions(value, e.currentTarget.selectionStart);
          }
        }}
        onKeyDown={handleKeyDown}
        onPaste={onPaste}
        onScroll={syncScroll}
        onBlur={closeSuggestionsSoon}
      />

      {suggestions && (suggestions.names.length > 0 || canCreate) && (
        <ul className="vsuggest" role="listbox" aria-label="Variables">
          {suggestions.names.map((name, index) => {
            const lookup = lookupVariable(name, sources);
            return (
              <li key={name}>
                <button
                  type="button"
                  role="option"
                  aria-selected={index === highlighted}
                  className={`vsuggest-item ${index === highlighted ? "vsuggest-item-active" : ""}`}
                  onMouseEnter={() => setHighlighted(index)}
                  onMouseDown={(e) => {
                    // Keep focus in the input so the caret can be restored.
                    e.preventDefault();
                    accept(name);
                  }}
                >
                  <span className="vsuggest-name">{name}</span>
                  <span className="vsuggest-value">
                    {lookup.state === "secret"
                      ? SECRET_MASK
                      : (lookup.captured?.value ?? lookup.variable?.value ?? "")}
                  </span>
                </button>
              </li>
            );
          })}

          {canCreate && (
            <li>
              <button
                type="button"
                role="option"
                aria-selected={highlighted === suggestions.names.length}
                className={`vsuggest-item vsuggest-create ${
                  highlighted === suggestions.names.length ? "vsuggest-item-active" : ""
                }`}
                onMouseEnter={() => setHighlighted(suggestions.names.length)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  accept(suggestions.query);
                }}
              >
                <Plus size={11} />
                Create “{suggestions.query}”
              </button>
            </li>
          )}
        </ul>
      )}

      {anchor && <VariablePopover anchor={anchor} onClose={() => setAnchor(null)} />}
    </div>
  );
}

/**
 * One `{{name}}` in the highlight layer.
 *
 * Renders the literal text so it lines up with the input character for
 * character; the chip is background and border only.
 */
function Chip({
  name,
  text,
  sources,
  onOpen,
}: {
  name: string;
  text: string;
  sources: LookupSources;
  onOpen: (name: string, element: HTMLElement) => void;
}) {
  const lookup = lookupVariable(name, sources);
  const state: VariableState = lookup.state;

  const shown =
    state === "secret"
      ? SECRET_MASK
      : (lookup.captured?.value ?? lookup.variable?.value ?? "");

  const where = lookup.captured
    ? "Captured from a response"
    : lookup.environmentName
      ? `Environment: ${lookup.environmentName}`
      : "";

  const title =
    state === "unresolved"
      ? `${name}\nVariable not found — click to create it`
      : `${name}\nValue: ${shown === "" ? "(empty)" : shown}${where ? `\n${where}` : ""}\nClick to edit`;

  const label =
    state === "unresolved"
      ? `Create variable ${name}`
      : `Edit variable ${name}`;

  return (
    <span
      className={`vchip vchip-${state}`}
      title={title}
      role="button"
      aria-label={label}
      // Reachable from the keyboard: a variable that can only be edited with a
      // mouse is not editable for everyone.
      tabIndex={0}
      onMouseDown={(e) => {
        // Claim the click before the input can take focus and move the caret.
        e.preventDefault();
        e.stopPropagation();
        onOpen(name, e.currentTarget);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(name, e.currentTarget);
        }
      }}
    >
      {text}
      {state === "secret" && <Lock className="vchip-lock" size={9} />}
    </span>
  );
}
