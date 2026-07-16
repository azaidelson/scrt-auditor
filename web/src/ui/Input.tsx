import { forwardRef } from "react";
import type { InputHTMLAttributes } from "react";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  error?: boolean;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { error, className, ...rest },
  ref
) {
  const classes = ["ui-input", error ? "ui-input--error" : "", className].filter(Boolean).join(" ");
  return <input ref={ref} className={classes} {...rest} />;
});
