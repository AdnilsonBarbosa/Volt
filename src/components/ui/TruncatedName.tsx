/**
 * A name that keeps its ending visible when it does not fit.
 *
 * Plain `text-overflow: ellipsis` cuts the tail, which is exactly where the
 * distinguishing part of a name usually lives: `Billing API (2)` and
 * `Billing API Copy` both render as `Billing AP…` in a narrow panel, and the
 * user is left looking at two rows that appear identical.
 *
 * So the tail is split into its own span that never shrinks; only the head
 * ellipsises. No measurement, no layout effect — the browser does it.
 */

/** How many trailing characters are protected from the ellipsis. */
const TAIL = 7;

export function TruncatedName({
  name,
  className = "",
}: {
  name: string;
  className?: string;
}) {
  // Short enough to fit almost anywhere: no need to split it.
  if (name.length <= TAIL + 4) {
    return (
      <span className={`tname ${className}`} title={name}>
        <span className="tname-head">{name}</span>
      </span>
    );
  }

  const head = name.slice(0, -TAIL);
  const tail = name.slice(-TAIL);

  return (
    <span className={`tname ${className}`} title={name}>
      <span className="tname-head">{head}</span>
      <span className="tname-tail">{tail}</span>
    </span>
  );
}
