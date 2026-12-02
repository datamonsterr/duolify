import { Icon } from "./blocks/shared";
import { REVISION_CHIPS } from "./revision";
import { revisionCopy as rc } from "./revision-messages";
import "./blocks/blocks.css";
import "./preview-panel.css";

/** The refine card: quick-change chips (choose any), the free Update button and Approve. Free
 * text lives in the thread composer; Update sends it together with the chips. */
export function RevisionComposer({
  chips,
  onToggle,
  onUpdate,
  onApprove,
  busy,
  canUpdate,
  canApprove,
  hint,
}: {
  chips: readonly string[];
  onToggle: (chip: string) => void;
  onUpdate: () => void;
  onApprove: () => void;
  busy: boolean;
  /** False when nothing is asked yet or the selected version is not the latest. */
  canUpdate: boolean;
  /** False until approval is routed (CB15). */
  canApprove: boolean;
  hint?: string;
}) {
  return (
    <div className="builder-blocks">
      <div className="bb-card revision-composer">
        <div className="revision-label">{rc.quick}</div>
        <div className="bb-options" role="group" aria-label={rc.quick}>
          {REVISION_CHIPS.map((chip) => {
            const on = chips.includes(chip);
            return (
              <button
                key={chip}
                type="button"
                className="bb-choice"
                aria-pressed={on}
                disabled={busy}
                onClick={() => onToggle(chip)}
              >
                {on && <Icon name="check" small />}
                {rc.chips[chip]}
              </button>
            );
          })}
        </div>
        <div className="bb-options">
          <button
            type="button"
            className="bb-button bb-secondary"
            disabled={busy || !canUpdate}
            onClick={onUpdate}
          >
            <Icon name="retry" small />
            {rc.update}
          </button>
          <button
            type="button"
            className="bb-button"
            disabled={busy || !canApprove}
            onClick={onApprove}
          >
            {rc.approve}
          </button>
        </div>
        {hint && (
          <p className="revision-hint" role="status">
            {hint}
          </p>
        )}
      </div>
    </div>
  );
}
