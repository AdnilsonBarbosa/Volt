import type { ButtonHTMLAttributes } from "react";

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  active?: boolean;
  danger?: boolean;
}

export function IconButton({ label, active, danger, className = "", children, ...rest }: IconButtonProps) {
  return (
    <button
      className={`icon-btn ${active ? "icon-btn-active" : ""} ${danger ? "icon-btn-danger" : ""} ${className}`}
      title={label}
      aria-label={label}
      {...rest}
    >
      {children}
    </button>
  );
}
