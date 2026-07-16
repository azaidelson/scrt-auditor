import { forwardRef } from "react";
import type { TextareaHTMLAttributes } from "react";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  error?: boolean;
}

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(function Textarea(
  { error, className, ...rest },
  ref
) {
  const classes = ["ui-textarea", error ? "ui-textarea--error" : "", className].filter(Boolean).join(" ");
  return <textarea ref={ref} className={classes} {...rest} />;
});
