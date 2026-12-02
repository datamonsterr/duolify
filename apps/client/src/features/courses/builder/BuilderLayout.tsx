import {
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Icon } from "../../design/Icon";
import { useMobileLayout } from "../../shell/AdaptiveLayouts";
import { BuilderSheet } from "./BuilderSheet";
import {
  BuilderSidebar,
  readBuilderPanelState,
  writeBuilderPanelState,
  type BuilderPanelState,
  type BuilderPanelsProps,
} from "./BuilderSidebar";
import "./builder-layout.css";

export type BuilderStep = {
  id: string;
  label: string;
  state: "done" | "now" | "todo";
};
export type BuilderLayoutProps = BuilderPanelsProps & {
  viewerId: string;
  title: ReactNode;
  steps: readonly BuilderStep[];
  credits?: { label: string; estimate?: boolean };
  children: ReactNode;
  composer: ReactNode;
  onClose: () => void;
};

// A viewer change must load that viewer's preferences, including when reusing a route.
export function BuilderLayout(props: BuilderLayoutProps) {
  return <BuilderWorkspace key={props.viewerId} {...props} />;
}
function BuilderWorkspace({
  viewerId,
  title,
  steps,
  credits,
  children,
  composer,
  onClose,
  ...panels
}: BuilderLayoutProps) {
  const mobile = useMobileLayout();
  const [state, setState] = useState(() => readBuilderPanelState(viewerId));
  const [sheetOpen, setSheetOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const thread = useRef<HTMLDivElement>(null);
  // Follow the newest turn: a turn added to the thread brings its end into view.
  useEffect(() => {
    const list = thread.current;
    const box = scroller.current;
    if (!list || !box || typeof MutationObserver === "undefined") return;
    let pinned = true;
    const toEnd = () => {
      box.scrollTop = box.scrollHeight;
    };
    const track = () => {
      pinned = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    };
    toEnd();
    box.addEventListener("scroll", track, { passive: true });
    // A new turn always follows; growth inside the last turn follows only while the learner is at the end.
    const added = new MutationObserver(() => {
      pinned = true;
      toEnd();
    });
    added.observe(list, { childList: true });
    const grown =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(() => {
            if (pinned) toEnd();
          });
    grown?.observe(list);
    return () => {
      box.removeEventListener("scroll", track);
      added.disconnect();
      grown?.disconnect();
    };
  }, []);
  const sidebarId = useId();
  const progressId = useId();
  const activeIndex = Math.max(
    0,
    steps.findIndex((step) => step.state === "now"),
  );
  const { labels } = panels;
  const complete = steps.every((step) => step.state === "done");
  function change(next: BuilderPanelState) {
    setState(next);
    writeBuilderPanelState(viewerId, next);
  }
  return (
    <div className="builder-layout">
      <header className="builder-header">
        <button
          className="builder-icon-button"
          type="button"
          aria-label={labels.close}
          onClick={onClose}
        >
          <Icon name="close" className="builder-icon" />
        </button>
        <h1>{title}</h1>
        {!mobile && (
          <nav className="builder-stepper" aria-label={labels.steps}>
            {steps.map((step, index) => (
              <Fragment key={step.id}>
                {index > 0 && (
                  <span className="builder-step-separator" aria-hidden="true" />
                )}
                <span
                  className={`builder-step ${step.state}`}
                  aria-current={step.state === "now" ? "step" : undefined}
                >
                  {step.state === "done" ? (
                    <Icon name="check" className="builder-icon" />
                  ) : (
                    index + 1
                  )}{" "}
                  {step.label}
                </span>
              </Fragment>
            ))}
          </nav>
        )}
        {credits && (
          <span
            className={`builder-chip builder-credits${credits.estimate ? " builder-credit-estimate" : ""}`}
          >
            {credits.estimate && <Icon name="gem" className="builder-icon" />}
            {credits.label}
          </span>
        )}
        {!mobile && (
          <button
            type="button"
            className="builder-icon-button builder-sidebar-toggle"
            aria-label={
              state.sidebarOpen ? labels.collapseSidebar : labels.expandSidebar
            }
            aria-expanded={state.sidebarOpen}
            aria-controls={sidebarId}
            onClick={() =>
              change({ ...state, sidebarOpen: !state.sidebarOpen })
            }
          >
            <Icon name="panel" className="builder-icon" />
          </button>
        )}
      </header>
      {mobile && (
        <button
          ref={trigger}
          type="button"
          className="builder-progress"
          aria-label={labels.openSheet}
          aria-describedby={progressId}
          aria-haspopup="dialog"
          aria-expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
        >
          <span className="builder-progress-segments" aria-hidden="true">
            {steps.map((step) => (
              <i className={step.state} key={step.id} />
            ))}
          </span>
          <span id={progressId}>
            {complete
              ? labels.complete
              : `${activeIndex + 1}/${steps.length} ${steps[activeIndex]?.label}`}
          </span>
          <Icon name="chevronDown" className="builder-icon" />
        </button>
      )}
      <div className="builder-workspace">
        <main className="builder-main">
          <div className="builder-thread-scroll" ref={scroller}>
            <div className="builder-thread" ref={thread}>
              {children}
            </div>
          </div>
          <div className="builder-composer-slot">{composer}</div>
        </main>
        {mobile ? (
          <BuilderSheet
            {...panels}
            open={sheetOpen}
            onClose={() => setSheetOpen(false)}
            tab={state.tab}
            onTabChange={(tab) => change({ ...state, tab })}
            returnFocusRef={trigger}
          />
        ) : (
          <BuilderSidebar
            {...panels}
            id={sidebarId}
            state={state}
            onChange={change}
          />
        )}
      </div>
    </div>
  );
}

export function BuilderTurn({
  side = "assistant",
  avatar,
  author,
  step,
  bubble,
  children,
}: {
  side?: "assistant" | "user";
  avatar: ReactNode;
  author: ReactNode;
  step?: ReactNode;
  bubble?: ReactNode;
  children?: ReactNode;
}) {
  const portrait = (
    <span className="builder-avatar" aria-hidden="true">
      {avatar}
    </span>
  );
  return (
    <div className={`builder-turn builder-turn-${side}`}>
      {side === "assistant" && portrait}
      <div className="builder-turn-content">
        <div className="builder-turn-meta">
          {author}
          {step && <span className="builder-chip builder-info">{step}</span>}
        </div>
        {bubble && <div className="builder-bubble">{bubble}</div>}
        {children && <div className="builder-blocks">{children}</div>}
      </div>
      {side === "user" && portrait}
    </div>
  );
}

// Caller owns textarea state and native controls, including disabled and submit behavior.
export function BuilderComposer({
  answering,
  textarea,
  microphone,
  send,
}: {
  answering: ReactNode;
  textarea: ReactNode;
  microphone?: ReactNode;
  send: ReactNode;
}) {
  return (
    <div className="builder-composer">
      <div className="builder-answering">{answering}</div>
      <div className="builder-composer-controls">
        <div className="builder-composer-editor">{textarea}</div>
        {microphone}
        {send}
      </div>
    </div>
  );
}
