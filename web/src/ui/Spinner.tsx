import type { CSSProperties } from "react";

/** Small spinner, driven by a CSS animation (see .ui-spinner in theme.css)
 * so it automatically respects `prefers-reduced-motion`. */
export function Spinner({ size = 16, className = "" }: { size?: number; className?: string }) {
  const style: CSSProperties = { width: size, height: size };
  return (
    <svg
      className={`ui-spinner ${className}`.trim()}
      style={style}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      role="presentation"
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" opacity="0.25" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}
