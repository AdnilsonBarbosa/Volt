import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

/**
 * A select that Fogo draws itself.
 *
 * A native `<select>` is the right element for this, but its popup is drawn by
 * the platform, not the page: on Windows the WebView renders a light,
 * square-cornered list in system font that no stylesheet can reach. Next to a
 * dark top bar it reads as a bug. Everything else here — the button, the
 * keyboard behaviour, the roles — exists to give that back.
 */

export interface DropdownOption {
  value: string;
  label: string;
  /** Shown to the right, dimmed: a count, a hint, a keyboard shortcut. */
  hint?: string;
}

interface DropdownProps {
  value: string;
  options: DropdownOption[];
  onChange: (value: string) => void;
  /** Names the control for screen readers and for tests. */
  label: string;
  title?: string;
  className?: string;
  disabled?: boolean;
  /** Leading icon, rendered inside the trigger. */
  icon?: React.ReactNode;
  /** Sits under the list, for a note about what the choice affects. */
  footer?: React.ReactNode;
}

export function Dropdown({
  value,
  options,
  onChange,
  label,
  title,
  className = "",
  disabled = false,
  icon,
  footer,
}: DropdownProps) {
  const [open, setOpen] = useState(false);
  const [highlighted, setHighlighted] = useState(0);
  const [rect, setRect] = useState<DOMRect | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const selected = options.find((o) => o.value === value);

  // Measured on open rather than tracked: the list is positioned once, and a
  // scroll or resize closes it instead of chasing the trigger around.
  useLayoutEffect(() => {
    if (!open) return;
    setRect(triggerRef.current?.getBoundingClientRect() ?? null);
    setHighlighted(selectedIndex);
  }, [open, selectedIndex]);

  useEffect(() => {
    if (!open) return;

    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (listRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const dismiss = () => setOpen(false);

    window.addEventListener("mousedown", close);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    // Capture: a scroll in any pane underneath would leave the list stranded.
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [open]);

  const pick = (next: string) => {
    setOpen(false);
    triggerRef.current?.focus();
    if (next !== value) onChange(next);
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }

    switch (event.key) {
      case "Escape":
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        break;
      case "ArrowDown":
        event.preventDefault();
        setHighlighted((i) => Math.min(options.length - 1, i + 1));
        break;
      case "ArrowUp":
        event.preventDefault();
        setHighlighted((i) => Math.max(0, i - 1));
        break;
      case "Home":
        event.preventDefault();
        setHighlighted(0);
        break;
      case "End":
        event.preventDefault();
        setHighlighted(options.length - 1);
        break;
      case "Enter":
      case " ":
        event.preventDefault();
        if (options[highlighted]) pick(options[highlighted].value);
        break;
    }
  };

  // Fixed, so a list longer than the bar is never clipped by it. Flipped above
  // the trigger when there is no room below.
  const listStyle: React.CSSProperties = {};
  if (rect) {
    const height = Math.min(options.length * 30 + 12, 320);
    const below = window.innerHeight - rect.bottom - 8;
    listStyle.left = Math.min(rect.left, Math.max(8, window.innerWidth - rect.width - 8));
    listStyle.minWidth = Math.max(rect.width, 180);
    if (below < height && rect.top > below) {
      listStyle.bottom = window.innerHeight - rect.top + 4;
    } else {
      listStyle.top = rect.bottom + 4;
    }
  }

  return (
    <>
      <button
        type="button"
        ref={triggerRef}
        className={`dropdown-trigger ${className}`}
        role="combobox"
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="listbox"
        title={title}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onKeyDown}
      >
        {icon}
        <span className="dropdown-value">{selected?.label ?? ""}</span>
        <ChevronDown size={12} className="dropdown-caret" aria-hidden />
      </button>

      {open && (
        <div
          className="dropdown-list"
          ref={listRef}
          style={listStyle}
          role="listbox"
          aria-label={label}
          tabIndex={-1}
          onKeyDown={onKeyDown}
        >
          {options.map((option, index) => (
            <button
              type="button"
              key={option.value}
              role="option"
              aria-selected={option.value === value}
              className={`dropdown-option ${index === highlighted ? "dropdown-option-active" : ""}`}
              onMouseEnter={() => setHighlighted(index)}
              onClick={() => pick(option.value)}
            >
              <span className="dropdown-tick" aria-hidden>
                {option.value === value && <Check size={12} />}
              </span>
              <span className="dropdown-label">{option.label}</span>
              {/* Hidden from the accessibility tree: a trailing count would
                  become part of the option's name, so "Local" with three
                  variables would announce itself as "Local 3". */}
              {option.hint !== undefined && (
                <span className="dropdown-hint" aria-hidden>
                  {option.hint}
                </span>
              )}
            </button>
          ))}

          {footer && <div className="dropdown-footer">{footer}</div>}
        </div>
      )}
    </>
  );
}
