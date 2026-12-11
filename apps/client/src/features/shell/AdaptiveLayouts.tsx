import { Icon } from "../design/Icon";
import { closeWithSheetMotion } from "../design/sheet/sheetMotion";
import { closeOnEscape, useEscapeLayer } from "../hotkeys/escape";
import { useCallback, useEffect, useId, useRef, type ReactNode } from "react";
import { useMobileLayout } from "./useAdaptiveLayout";

/** The lesson player keeps a docked side panel only from 75rem. */
export const sheetBelow75rem = "(width < 75rem)";

// Children remain in one DOM tree. Feature owners retain business/draft state.
export function ResponsivePanel({
  title,
  open,
  onClose,
  children,
  mobilePresentation = "sheet",
  sheetQuery,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  mobilePresentation?: "sheet" | "step";
  /** Media query under which the panel is a modal sheet; defaults to phone widths. */
  sheetQuery?: string;
}) {
  const mobile = useMobileLayout(sheetQuery);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const close = useRef(onClose);
  const isSheet = mobile && mobilePresentation === "sheet";
  const requestClose = useCallback(() => {
    if (isSheet) closeWithSheetMotion(panel.current, () => close.current());
    else close.current();
  }, [isSheet]);
  useEscapeLayer(
    mobile ? "sheet" : "side_panel",
    open ? requestClose : undefined,
    undefined,
    () => panel.current,
  );
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!open) return;
    const active = document.activeElement;
    // An already-open sheet can replay its effects after focus moved inside.
    if (!panel.current?.contains(active)) {
      trigger.current = active instanceof HTMLElement ? active : null;
    }
    const target = trigger.current;
    return () => {
      queueMicrotask(() => {
        if (target?.isConnected) target.focus({ preventScroll: true });
      });
    };
  }, [open]);
  useEffect(() => {
    if (!open || !mobile) return;
    const node = panel.current!;
    const inert: { node: Element; wasInert: boolean }[] = [];
    let branch: Element = node;
    while (branch.parentElement) {
      for (const sibling of branch.parentElement.children) {
        if (sibling !== branch) {
          inert.push({
            node: sibling,
            wasInert: sibling.hasAttribute("inert"),
          });
          sibling.setAttribute("inert", "");
        }
      }
      branch = branch.parentElement;
    }
    const controls = () =>
      [
        ...node.querySelectorAll<HTMLElement>(
          'a[href], button:not(:disabled), textarea:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]',
        ),
      ].filter((el) => !el.closest("[hidden]"));
    const focusFirst = () =>
      (controls()[0] ?? node).focus({ preventScroll: true });
    if (!node.contains(document.activeElement)) focusFirst();
    const contain = (event: FocusEvent) => {
      if (!node.contains(event.target as Node)) focusFirst();
    };
    const keyboard = (event: KeyboardEvent) => {
      // A nested open modal <dialog> is the topmost layer: it owns Escape and Tab, so one Escape
      // closes only that layer and the panel stays open for the next.
      const nested =
        event.target instanceof Element
          ? event.target.closest("dialog[open]")
          : null;
      if (nested && nested !== node && node.contains(nested)) return;
      if (closeOnEscape(event, requestClose)) return;
      if (event.key === "Tab") {
        const items = controls(),
          first = items[0],
          last = items[items.length - 1];
        if (!first) {
          event.preventDefault();
          node.focus();
        } else if (
          event.shiftKey &&
          (document.activeElement === first || document.activeElement === node)
        ) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("focusin", contain);
    node.addEventListener("keydown", keyboard);
    return () => {
      node.removeAttribute("data-sheet-closing");
      document.removeEventListener("focusin", contain);
      node.removeEventListener("keydown", keyboard);
      for (const item of inert)
        if (!item.wasInert) item.node.removeAttribute("inert");
    };
  }, [open, mobile, requestClose]);
  return (
    <div
      className={`panel-host panel-${mobilePresentation}`}
      hidden={!open}
      onClick={(event) => {
        if (
          event.target === event.currentTarget &&
          mobile &&
          mobilePresentation === "sheet"
        )
          requestClose();
      }}
    >
      <div
        ref={panel}
        className={isSheet ? "adaptive-panel motion-dialog" : "adaptive-panel"}
        data-sheet-open={isSheet && open ? "" : undefined}
        role={isSheet ? "dialog" : "region"}
        aria-modal={isSheet ? true : undefined}
        aria-labelledby={id}
        tabIndex={-1}
      >
        <header className="panel-heading">
          <h2 id={id}>{title}</h2>
          <button
            className="duo-button quiet panel-close"
            onClick={requestClose}
            aria-label={`Close ${title}`}
            title={`Close ${title}`}
          >
            <Icon name="close" />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}

export function PanelLayout({
  children,
  panel,
}: {
  children: ReactNode;
  panel: ReactNode;
}) {
  return (
    <div className="panel-layout">
      <div className="panel-main">{children}</div>
      {panel}
    </div>
  );
}

export function ListDetailLayout({
  list,
  detail,
  detailActive,
  back,
}: {
  list: ReactNode;
  detail: ReactNode;
  detailActive: boolean;
  back: ReactNode;
}) {
  const mobile = useMobileLayout();
  return (
    <div className="list-detail-layout">
      <div hidden={mobile && detailActive}>{list}</div>
      <div hidden={mobile && !detailActive}>
        {mobile && back}
        {detail}
      </div>
    </div>
  );
}
