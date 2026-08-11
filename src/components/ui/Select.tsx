import type { SelectHTMLAttributes } from "react";

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {}

export function Select({ className = "", children, ...rest }: SelectProps) {
  return (
    <div className="select-wrap">
      <select className={`select ${className}`} {...rest}>
        {children}
      </select>
      <span className="select-caret" aria-hidden>
        ▾
      </span>
    </div>
  );
}
