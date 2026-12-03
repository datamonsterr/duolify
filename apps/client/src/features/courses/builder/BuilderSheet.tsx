import { useId, useRef, type RefObject } from "react";
import { Icon } from "../../design/Icon";
import { Sheet } from "../../design/sheet/Sheet";
import { type BuilderPanel, type BuilderPanelsProps } from "./BuilderSidebar";

export function BuilderSheet({
  open,
  onClose,
  tab,
  onTabChange,
  returnFocusRef,
  labels,
  checkpointCount,
  previewCount,
  checkpoints,
  preview,
}: BuilderPanelsProps & {
  open: boolean;
  onClose: () => void;
  tab: BuilderPanel;
  onTabChange: (tab: BuilderPanel) => void;
  returnFocusRef: RefObject<HTMLButtonElement | null>;
}) {
  const id = useId();
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const panels = ["checkpoints", "preview"] as const;
  return (
    <div className="builder-sheet-host">
      <Sheet
        open={open}
        onClose={onClose}
        title={labels.sheet}
        sheetId="course_brief"
        returnFocusRef={returnFocusRef}
      >
        <span className="builder-grab" aria-hidden="true" />
        <div className="builder-tabs" role="tablist" aria-label={labels.sheet}>
          {panels.map((panel, index) => (
            <button
              key={panel}
              ref={(node) => {
                tabs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`${id}-${panel}-tab`}
              aria-controls={`${id}-${panel}-content`}
              aria-selected={tab === panel}
              tabIndex={tab === panel ? 0 : -1}
              onClick={() => onTabChange(panel)}
              onKeyDown={(event) => {
                const rtl =
                  getComputedStyle(event.currentTarget).direction === "rtl";
                const forward = rtl ? "ArrowLeft" : "ArrowRight";
                const backward = rtl ? "ArrowRight" : "ArrowLeft";
                if (![forward, backward, "Home", "End"].includes(event.key))
                  return;
                event.preventDefault();
                const next =
                  event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? 1
                      : (index + 1) % 2;
                onTabChange(panels[next]);
                tabs.current[next]?.focus();
              }}
            >
              <Icon
                name={panel === "checkpoints" ? "flag" : "eye"}
                className="builder-icon"
              />
              <span>{labels[panel]}</span>{" "}
              <span>
                {panel === "checkpoints" ? checkpointCount : previewCount}
              </span>
            </button>
          ))}
        </div>
        {panels.map((panel) => (
          <div
            key={panel}
            role="tabpanel"
            tabIndex={0}
            id={`${id}-${panel}-content`}
            aria-labelledby={`${id}-${panel}-tab`}
            hidden={tab !== panel}
            className="builder-sheet-panel"
          >
            {panel === "checkpoints" ? checkpoints : preview}
          </div>
        ))}
      </Sheet>
    </div>
  );
}
