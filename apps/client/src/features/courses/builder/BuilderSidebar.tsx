import { useId, useRef, type ReactNode } from "react";
import { Icon } from "../../design/Icon";

export type BuilderPanel = "checkpoints" | "preview";
export type BuilderPanelState = {
  sidebarOpen: boolean;
  checkpointsOpen: boolean;
  previewOpen: boolean;
  tab: BuilderPanel;
};
const initialState: BuilderPanelState = {
  sidebarOpen: true,
  checkpointsOpen: true,
  previewOpen: true,
  tab: "checkpoints",
};
const storageKey = (viewerId: string) =>
  `duolify:builder-panels:v1:${encodeURIComponent(viewerId)}`;

// Presentation preferences only: no course content or session state is cached here.
export function readBuilderPanelState(viewerId: string): BuilderPanelState {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(storageKey(viewerId)) ?? "null",
    );
    if (value && typeof value === "object") {
      const state = value as Record<string, unknown>;
      if (
        typeof state.sidebarOpen === "boolean" &&
        typeof state.checkpointsOpen === "boolean" &&
        typeof state.previewOpen === "boolean" &&
        (state.tab === "checkpoints" || state.tab === "preview")
      ) {
        return {
          sidebarOpen: state.sidebarOpen,
          checkpointsOpen: state.checkpointsOpen,
          previewOpen: state.previewOpen,
          tab: state.tab,
        };
      }
    }
  } catch {
    /* Storage may be unavailable or left by a different client version. */
  }
  return { ...initialState };
}
export function writeBuilderPanelState(
  viewerId: string,
  state: BuilderPanelState,
) {
  try {
    localStorage.setItem(storageKey(viewerId), JSON.stringify(state));
  } catch {
    /* Layout remains usable with storage disabled or full. */
  }
}

export type BuilderLabels = {
  close: string;
  steps: string;
  sidebar: string;
  collapseSidebar: string;
  expandSidebar: string;
  checkpoints: string;
  preview: string;
  openCheckpoints: string;
  openPreview: string;
  sheet: string;
  openSheet: string;
  complete: string;
};
export type BuilderPanelsProps = {
  labels: BuilderLabels;
  checkpointCount: ReactNode;
  previewCount?: ReactNode;
  checkpoints: ReactNode;
  preview: ReactNode;
};

export function BuilderSidebar({
  state,
  onChange,
  labels,
  checkpointCount,
  previewCount,
  checkpoints,
  preview,
  id,
}: BuilderPanelsProps & {
  state: BuilderPanelState;
  onChange: (state: BuilderPanelState) => void;
  id: string;
}) {
  const panelId = useId();
  const headings = useRef<Partial<Record<BuilderPanel, HTMLButtonElement>>>({});
  const openPanel = (panel: BuilderPanel) => {
    onChange({
      ...state,
      sidebarOpen: true,
      [panel === "checkpoints" ? "checkpointsOpen" : "previewOpen"]: true,
      tab: panel,
    });
    queueMicrotask(() => headings.current[panel]?.focus());
  };
  return (
    <aside
      id={id}
      className={`builder-sidebar ${state.sidebarOpen ? "" : "builder-rail"}`}
      aria-label={labels.sidebar}
    >
      <div className="builder-rail-controls" hidden={state.sidebarOpen}>
        <button
          type="button"
          className="builder-icon-button"
          aria-label={labels.openCheckpoints}
          onClick={() => openPanel("checkpoints")}
        >
          <Icon name="flag" className="builder-icon" />
        </button>
        <span className="builder-chip builder-success">{checkpointCount}</span>
        <button
          type="button"
          className="builder-icon-button"
          aria-label={labels.openPreview}
          onClick={() => openPanel("preview")}
        >
          <Icon name="eye" className="builder-icon" />
        </button>
      </div>
      <div className="builder-panel-stack" hidden={!state.sidebarOpen}>
        {(["checkpoints", "preview"] as const).map((panel) => {
          const open =
            panel === "checkpoints" ? state.checkpointsOpen : state.previewOpen;
          const contentId = `${panelId}-${panel}`;
          return (
            <section className="builder-panel" data-expanded={open} key={panel}>
              <button
                ref={(node) => {
                  if (node) headings.current[panel] = node;
                }}
                type="button"
                className="builder-panel-heading"
                aria-expanded={open}
                aria-controls={contentId}
                onClick={() =>
                  onChange({
                    ...state,
                    [panel === "checkpoints"
                      ? "checkpointsOpen"
                      : "previewOpen"]: !open,
                  })
                }
              >
                <span className="builder-panel-chevron">
                  <Icon name="chevronDown" className="builder-icon" />
                </span>
                <Icon
                  name={panel === "checkpoints" ? "flag" : "eye"}
                  className="builder-icon"
                />
                <b>{labels[panel]}</b>{" "}
                <span
                  className={`builder-chip ${panel === "checkpoints" ? "builder-success" : "builder-info"}`}
                >
                  {panel === "checkpoints" ? checkpointCount : previewCount}
                </span>
              </button>
              <div id={contentId} className="builder-panel-body" hidden={!open}>
                {panel === "checkpoints" ? checkpoints : preview}
              </div>
            </section>
          );
        })}
      </div>
    </aside>
  );
}
