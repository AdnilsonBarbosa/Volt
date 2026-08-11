import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Shared drag behaviour for the resizable panel dividers.
 *
 * Listeners live on the window only while a drag is active, so an idle app
 * registers nothing. Text selection is suppressed during the drag, otherwise
 * dragging over the editor selects its contents.
 */
export function useDragResize(onMove: (event: PointerEvent) => void) {
  const [dragging, setDragging] = useState(false);
  const onMoveRef = useRef(onMove);
  onMoveRef.current = onMove;

  const start = useCallback((event: React.PointerEvent) => {
    event.preventDefault();
    setDragging(true);
  }, []);

  useEffect(() => {
    if (!dragging) return;

    const move = (event: PointerEvent) => onMoveRef.current(event);
    const stop = () => setDragging(false);

    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    document.body.classList.add("is-resizing");

    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      document.body.classList.remove("is-resizing");
    };
  }, [dragging]);

  return { dragging, start };
}
