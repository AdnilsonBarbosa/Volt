/**
 * Lets non-React code (the stores) raise a toast without importing React.
 *
 * The provider registers the real implementation on mount; until then messages
 * are dropped rather than queued — a toast that arrives before the UI exists
 * has nothing to interrupt.
 */
export type NotifyKind = "info" | "success" | "error" | "warning";

type Notifier = (message: string, kind: NotifyKind) => void;

let notifier: Notifier | null = null;

export function setNotifier(fn: Notifier | null) {
  notifier = fn;
}

export function notify(message: string, kind: NotifyKind = "info") {
  notifier?.(message, kind);
}
