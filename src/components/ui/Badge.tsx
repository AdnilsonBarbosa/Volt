export function Badge({ kind = "neutral", children }: { kind?: "neutral" | "success" | "danger" | "warning"; children: React.ReactNode }) {
  return <span className={`badge badge-${kind}`}>{children}</span>;
}
