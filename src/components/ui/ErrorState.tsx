/**
 * A failure, explained.
 *
 * What went wrong, then where, then what to do about it — and never a stack
 * trace: those go to the log file, where someone debugging Volt can find them.
 */
export function ErrorState({
  title,
  message,
  hint,
  action,
}: {
  title: string;
  message: string;
  hint?: string | null;
  /** Usually a way to try again. */
  action?: React.ReactNode;
}) {
  return (
    <div className="error-state">
      <div className="error-title">{title}</div>
      <div className="error-message">{message}</div>
      {hint && <div className="error-hint">{hint}</div>}
      {action && <div className="error-action">{action}</div>}
    </div>
  );
}
