import { forwardRef } from "react";
import "../chat/guided-chat.css";

/** The one 44 px × close control for every dialog and sheet. Icon only; the name is the aria-label. */
export const CloseButton = forwardRef<
  HTMLButtonElement,
  { onClick: () => void; label?: string; disabled?: boolean }
>(function CloseButton({ onClick, label = "Close", disabled }, ref) {
  return (
    <button
      ref={ref}
      type="button"
      className="guided-sheet-close"
      onClick={disabled ? undefined : onClick}
      aria-label={label}
      aria-disabled={disabled || undefined}
    >
      <span aria-hidden="true">×</span>
    </button>
  );
});
