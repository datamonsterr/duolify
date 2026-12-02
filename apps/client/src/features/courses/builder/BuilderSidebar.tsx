import { useId, useRef, type ReactNode } from "react";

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
};
export type BuilderPanelsProps = {
  labels: BuilderLabels;
  checkpointCount: ReactNode;
  previewCount?: ReactNode;
  checkpoints: ReactNode;
  preview: ReactNode;
};

export function BuilderIcon({
  name,
}: {
  name:
    | "flag"
    | "eye"
    | "panel"
    | "close"
    | "chevron"
    | "check"
    | "credits"
    | "spark"
    | "send";
}) {
  const paths = {
    flag: "M5 21V4h11l-2 4 2 4H5",
    eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0",
    panel:
      "M15 4v16 M6 4h12a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z",
    close: "M6 6l12 12M18 6 6 18",
    chevron: "M5 9l7 7 7-7",
    check: "M5 12.5l4.5 4.5L19 7.5",
    credits: "M7 4h10l4 5-9 11L3 9z M3 9h18",
    send: "M4 12 20 4l-5 16-3.5-6.5z M11.5 13.5 20 4",
    spark:
      "M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6",
  };
  return (
    <svg
      className={`builder-icon builder-icon-${name}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}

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
          <BuilderIcon name="flag" />
        </button>
        <span className="builder-chip builder-success">{checkpointCount}</span>
        <button
          type="button"
          className="builder-icon-button"
          aria-label={labels.openPreview}
          onClick={() => openPanel("preview")}
        >
          <BuilderIcon name="eye" />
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
                  <BuilderIcon name="chevron" />
                </span>
                <BuilderIcon name={panel === "checkpoints" ? "flag" : "eye"} />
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
