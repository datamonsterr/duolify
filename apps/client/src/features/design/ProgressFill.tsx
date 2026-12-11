import type { CSSProperties } from "react";
import "./progress-fill.css";

/** The parent progressbar provides the accessible value; only the painted fill scales. */
export function ProgressFill({ value, max }: { value: number; max: number }) {
  const fraction = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  return (
    <span
      className="progress-fill"
      aria-hidden="true"
      style={{ "--progress-fraction": fraction } as CSSProperties}
    />
  );
}
