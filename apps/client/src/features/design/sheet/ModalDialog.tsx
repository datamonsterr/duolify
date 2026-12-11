import { useEffect, useRef, type ReactNode } from "react";
import { FooterSlotProvider } from "./FooterSlot";
import "./modal-dialog.css";
import { closeWithSheetMotion } from "./sheetMotion";

const focusable =
  'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex="0"]';

export type ModalDialogProps = {
  onClose: () => void;
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-busy"?: boolean;
  "data-testid"?: string;
  "data-kind"?: string;
  /** Focus target on close when nothing outside the dialog had focus (auto-opened dialogs). */
  returnFocus?: () => HTMLElement | null;
};

/**
 * Shared modal for confirms and guided dialogs. Native `showModal()` makes the
 * page inert and contains Tab; this adds initial focus, Escape / scrim close and
 * focus restore to the opener (plus a Tab wrap for platforms without showModal).
 */
export function ModalDialog({
  onClose,
  children,
  className = "",
  returnFocus,
  ...aria
}: ModalDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  const fallback = useRef(returnFocus);
  useEffect(() => {
    close.current = onClose;
    fallback.current = returnFocus;
  });
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const opener =
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    if (!node.contains(document.activeElement))
      node.querySelector<HTMLElement>(focusable)?.focus();
    return () => {
      if (typeof node.close === "function" && node.open) node.close();
      else node.removeAttribute("open");
      if (opener?.isConnected) opener.focus();
      else fallback.current?.()?.focus();
    };
  }, []);
  function requestClose() {
    closeWithSheetMotion(ref.current, () => close.current());
  }
  return (
    <dialog
      ref={ref}
      {...aria}
      aria-modal="true"
      className={`modal-dialog motion-dialog ${className}`.trim()}
      onCancel={(event) => {
        event.preventDefault();
        requestClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          requestClose();
        } else if (event.key === "Tab") {
          const nodes = [
            ...(ref.current?.querySelectorAll<HTMLElement>(focusable) ?? []),
          ];
          const first = nodes[0];
          const last = nodes[nodes.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }
      }}
    >
      {/* A nested modal keeps its own actions, never the outer dialog's footer. */}
      <FooterSlotProvider value={null}>{children}</FooterSlotProvider>
    </dialog>
  );
}
