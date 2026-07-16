import { forwardRef } from "react";
import type { SelectHTMLAttributes } from "react";

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  error?: boolean;
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(function Select(
  { error, className, children, ...rest },
  ref
) {
  const classes = ["ui-select", error ? "ui-select--error" : "", className].filter(Boolean).join(" ");
  return (
    <select ref={ref} className={classes} {...rest}>
      {children}
    </select>
  );
});
