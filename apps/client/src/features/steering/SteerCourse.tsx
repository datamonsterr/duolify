import { useRef, useState, type RefObject } from "react";
import { guidedEnabled } from "../guided-chat/flags";
import { Sheet } from "../design/sheet/Sheet";
import { Button } from "../design/Button";
import { InstructionPanel } from "./InstructionPanel";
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
  const [executing, setExecuting] = useState({ edit: false, replan: false });
  if (!open) return null;
  return (
    <Sheet
      open
      dismissible={!executing.edit && !executing.replan}
      title="Steer your course"
      sheetId="course_steering"
      returnFocusRef={trigger}
      onClose={onClose}
    >
      <div className="steering-instructions" hidden={replan}>
        <InstructionPanel
          courseId={courseId}
          guided={guidedEnabled("course_steer")}
          onExecuting={(edit) =>
            setExecuting((state) =>
              state.edit === edit ? state : { ...state, edit },
            )
          }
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
            onExecuting={(replan) =>
              setExecuting((state) =>
                state.replan === replan ? state : { ...state, replan },
              )
            }
            onState={setReplanState}
            onBack={() => {
              setReplan(false);
              requestAnimationFrame(() => replanTrigger.current?.focus());
            }}
          />
        </div>
      )}
    </Sheet>
  );
}
