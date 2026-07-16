import { useId } from "react";
import type { ReactElement } from "react";

export interface FieldProps {
  label: string;
  helper?: string;
  error?: string;
  children: (inputProps: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactElement;
}

/**
 * Wraps a form control with a visible label and optional helper/error text.
 * Pass a render-prop child so Field can inject a stable id + aria wiring
 * into the underlying Input/Textarea/Select.
 */
export function Field({ label, helper, error, children }: FieldProps) {
  const id = useId();
  const helperId = helper ? `${id}-helper` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [errorId, helperId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="ui-field">
      <label className="ui-field__label" htmlFor={id}>
        {label}
      </label>
      {children({ id, "aria-describedby": describedBy, "aria-invalid": Boolean(error) })}
      {error ? (
        <span className="ui-field__error" id={errorId}>
          {error}
        </span>
      ) : helper ? (
        <span className="ui-field__helper" id={helperId}>
          {helper}
        </span>
      ) : null}
    </div>
  );
}
