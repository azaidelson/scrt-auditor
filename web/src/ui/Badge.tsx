import type { HTMLAttributes, ReactNode } from "react";

export type BadgeStatus =
  | "queued"
  | "running"
  | "complete"
  | "failed"
  | "cancelled"
  | "critical"
  | "high"
  | "medium"
  | "low"
  | "info";

export interface BadgeProps extends Omit<HTMLAttributes<HTMLSpanElement>, "children"> {
  status: BadgeStatus;
  children?: ReactNode;
}

/** Status/severity pill. Defaults its label to the status name if no children are given. */
export function Badge({ status, children, className, ...rest }: BadgeProps) {
  const classes = ["ui-badge", `ui-badge--${status}`, className].filter(Boolean).join(" ");
  return (
    <span className={classes} {...rest}>
      <span className="ui-badge__dot" />
      {children ?? status}
    </span>
  );
}
