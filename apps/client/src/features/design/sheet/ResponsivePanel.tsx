import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { trackGuidedUi, type GuidedSheetId } from "../../../lib/analytics";
import { Sheet } from "./Sheet";

const query = "(max-width: 47.999rem)";
function subscribe(notify: () => void) {
  if (!window.matchMedia) return () => {};
  const media = window.matchMedia(query);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
function snapshot() {
  return window.matchMedia?.(query).matches ?? false;
}
export function ResponsivePanel({
  title,
  triggerLabel,
  hint,
  sheetId,
  children,
  onPausePlayer,
  onVisibilityChange,
  alwaysVisible = false,
  open: controlledOpen,
  onOpenChange,
}: {
  title: string;
  triggerLabel: string;
  // Short status shown on the trigger, e.g. how many questions wait (mobile discoverability).
  hint?: string;
  sheetId: GuidedSheetId;
  children: ReactNode;
  onPausePlayer?: () => void;
  onVisibilityChange?: (visible: boolean) => void;
  /** Keep important inline content visible on narrow screens without covering page actions. */
  alwaysVisible?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const mobile = useSyncExternalStore(subscribe, snapshot, () => false);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const visible = alwaysVisible || !mobile || open;
  useEffect(() => onVisibilityChange?.(visible), [visible, onVisibilityChange]);
  function setOpen(value: boolean) {
    setLocalOpen(value);
    onOpenChange?.(value);
  }
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <div className="guided-responsive-panel">
      <button
        type="button"
        ref={trigger}
        className="duo-button secondary guided-panel-trigger"
        hidden={alwaysVisible}
        aria-haspopup="dialog"
        aria-expanded={mobile && open}
        onClick={() => {
          trackGuidedUi({
            event: "ui_control_activated",
            surface: "sheet",
            controlId: "open",
          });
          setOpen(true);
        }}
      >
        {triggerLabel}
        {hint && (
          <>
            {" "}
            <span className="guided-panel-badge">{hint}</span>
          </>
        )}
      </button>
      <Sheet
        open={visible}
        modal={mobile && !alwaysVisible}
        title={title}
        sheetId={sheetId}
        onClose={() => setOpen(false)}
        onPausePlayer={onPausePlayer}
        returnFocusRef={trigger}
      >
        {children}
      </Sheet>
    </div>
  );
}
