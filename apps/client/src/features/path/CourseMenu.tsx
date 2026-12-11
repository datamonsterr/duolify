import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from "react";
import { Icon, type IconName } from "../design/Icon";
import { CloseButton } from "../design/sheet/CloseButton";
import { AppLink } from "../../lib/navigation";
import "./path.css";

export type CourseMenuItem = {
  id: string;
  label: string;
  icon: IconName;
  /** Runs the action. Items with `href` navigate instead. */
  onSelect?: () => void;
  href?: string;
  /** When set the item stays visible but inert, and the reason is shown under the label. */
  disabledReason?: string;
  testId?: string;
  /** Short secondary text, e.g. a size. */
  hint?: string;
};

const query = "(max-width: 47.999rem)";
function subscribe(notify: () => void) {
  if (!window.matchMedia) return () => {};
  const media = window.matchMedia(query);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
const snapshot = () => window.matchMedia?.(query).matches ?? false;

/** N1: popover on desktop, bottom sheet on phone. Holds the course actions that are not the path's primary. */
export function CourseMenu({
  items,
  label = "Course actions",
}: {
  items: CourseMenuItem[];
  label?: string;
}) {
  const mobile = useSyncExternalStore(subscribe, snapshot, () => false);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const menuId = useId();
  const titleId = useId();

  function close(restoreFocus = true) {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  }

  // Focus the first item on open; the phone sheet is a native modal dialog, so focus is trapped by the platform.
  useEffect(() => {
    if (!open) return;
    const node = dialog.current;
    if (mobile && node && !node.open) {
      if (typeof node.showModal === "function") node.showModal();
      else node.setAttribute("open", "");
    }
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const opener = trigger.current;
    return () => {
      if (node?.open && typeof node.close === "function") node.close();
      // A modal dialog makes the page inert until it closes, so return focus only now.
      if (mobile) opener?.focus();
    };
  }, [open, mobile]);

  // Desktop popover: a press outside dismisses it.
  useEffect(() => {
    if (!open || mobile) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open, mobile]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const nodes = [
      ...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ??
        []),
    ];
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      event.preventDefault();
      nodes[(i + nodes.length) % nodes.length]?.focus();
    };
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(nodes.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === "Tab" && !mobile) close(false);
  }

  function choose(item: CourseMenuItem) {
    if (item.disabledReason) return;
    close();
    item.onSelect?.();
  }

  const list = (
    <div
      role="menu"
      id={menuId}
      aria-label={label}
      className="course-menu-list"
      onKeyDown={onKeyDown}
    >
      {items.map((item) => {
        const reasonId = `${menuId}-${item.id}-reason`;
        const inner = (
          <>
            <Icon name={item.icon} />
            <span className="course-menu-text">
              <span>{item.label}</span>
              {item.disabledReason ? (
                <small id={reasonId}>{item.disabledReason}</small>
              ) : null}
            </span>
            {item.hint && !item.disabledReason ? (
              <small className="course-menu-hint">{item.hint}</small>
            ) : null}
          </>
        );
        const shared = {
          role: "menuitem",
          className: "course-menu-item",
          "data-testid": item.testId,
          "aria-disabled": item.disabledReason ? true : undefined,
          "aria-describedby": item.disabledReason ? reasonId : undefined,
        } as const;
        return item.href && !item.disabledReason ? (
          <AppLink
            key={item.id}
            {...shared}
            href={item.href}
            onClick={() => close(false)}
          >
            {inner}
          </AppLink>
        ) : (
          <button
            key={item.id}
            type="button"
            {...shared}
            onClick={() => choose(item)}
          >
            {inner}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="course-menu" ref={root}>
      <button
        type="button"
        ref={trigger}
        className="course-menu-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <Icon name="more" />
      </button>
      {open && !mobile && <div className="course-menu-popover">{list}</div>}
      {open && mobile && (
        <dialog
          ref={dialog}
          className="course-menu-sheet"
          aria-labelledby={titleId}
          onCancel={(event) => {
            event.preventDefault();
            close();
          }}
        >
          <div className="course-menu-sheet-head">
            <h2 id={titleId}>{label}</h2>
            <CloseButton onClick={() => close()} />
          </div>
          {list}
        </dialog>
      )}
    </div>
  );
}
