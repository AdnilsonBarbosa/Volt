import type { InputHTMLAttributes } from "react";

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export function Input({ className = "", invalid, ...rest }: InputProps) {
  return (
    <input className={`input ${invalid ? "input-invalid" : ""} ${className}`} {...rest} />
  );
}
