import { closeOnEscape } from "../hotkeys/escape";
import { useEffect, useRef, useState, type RefObject } from "react";
import { guidedEnabled } from "../guided-chat/flags";
import { Sheet } from "../design/sheet/Sheet";
import { Button } from "../design/Button";
import { InstructionPanel } from "./InstructionPanel";
import { useMobile } from "./useMobile";
import { ReplanPanel, type ReplanState } from "./ReplanPanel";
/** The steering sheet. The entry chips live on the unit banner and pass `open`, `onClose` and their own ref. */
export function SteerCourse({
  courseId,
  open,
  onClose,
  trigger,
  startAtReplan = false,
}: {
  courseId: string;
  open: boolean;
  onClose: () => void;
  trigger: RefObject<HTMLButtonElement | null>;
  /** Open on the re-plan panel (the Outline chip). */
  startAtReplan?: boolean;
}) {
  const [replan, setReplan] = useState(startAtReplan);
  const [started, setStarted] = useState(startAtReplan);
  const [replanState, setReplanState] = useState<ReplanState>({});
  const replanTrigger = useRef<HTMLButtonElement>(null);
  const mobile = useMobile();
  useEffect(() => {
    if (!open || mobile) return;
    const onKey = (event: KeyboardEvent) =>
      closeOnEscape(
        event,
        () => {
          onClose();
          trigger.current?.focus();
        },
        "learn",
      );
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, mobile, onClose, trigger]);
  function close() {
    onClose();
    trigger.current?.focus();
  }
  return (
    <div className="steering-workspace">
      {open && (
        <Sheet
          open
          modal={mobile}
          title="Steer your course"
          sheetId="course_steering"
          returnFocusRef={trigger}
          onClose={close}
        >
          <div hidden={replan}>
            <InstructionPanel
              courseId={courseId}
              guided={guidedEnabled("course_steer")}
            />
            <Button
              ref={replanTrigger}
              variant="secondary"
              onClick={() => {
                setStarted(true);
                setReplan(true);
              }}
            >
              Re-plan remaining outline
            </Button>
          </div>
          {started && (
            <div hidden={!replan}>
              <ReplanPanel
                courseId={courseId}
                initial={replanState}
                onState={setReplanState}
                onBack={() => {
                  setReplan(false);
                  requestAnimationFrame(() => replanTrigger.current?.focus());
                }}
              />
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
