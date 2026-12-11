import {
  Children,
  cloneElement,
  useEffect,
  useId,
  useRef,
  useState,
  type HTMLAttributes,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { useEscapeLayer } from "../../hotkeys/escape";
import { useMobileLayout } from "../../shell/useAdaptiveLayout";
import { Icon } from "../Icon";
import { useUiPreferences } from "../localization/Preferences";
import { CloseButton } from "../sheet/CloseButton";
import "./overflow-menu.css";

export function OverflowMenu({
  items,
  label,
}: {
  items: readonly ReactElement<HTMLAttributes<HTMLElement>>[];
  label?: string;
}) {
  const { t } = useUiPreferences();
  const name = label ?? t("nav.more");
  const mobile = useMobileLayout();
  const [openAt, setOpenAt] = useState<"first" | "last" | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const titleId = useId();

  function close(restoreFocus = true) {
    const node = dialog.current;
    if (node?.open) {
      if (typeof node.close === "function") node.close();
      else node.removeAttribute("open");
    }
    setOpenAt(null);
    if (restoreFocus) trigger.current?.focus({ preventScroll: true });
  }

  useEscapeLayer(
    "menu",
    openAt ? close : undefined,
    undefined,
    () => menu.current,
  );

  function menuItems() {
    return [
      ...(menu.current?.querySelectorAll<HTMLElement>(
        '[role="menuitem"]:not(:disabled)',
      ) ?? []),
    ];
  }

  useEffect(() => {
    if (!openAt) return;
    const node = dialog.current;
    if (mobile && node && !node.open) {
      if (typeof node.showModal === "function") node.showModal();
      else node.setAttribute("open", "");
    }
    const items = menuItems();
    const item = openAt === "first" ? items[0] : items[items.length - 1];
    (item ?? menu.current)?.focus();
  }, [openAt, mobile]);

  useEffect(() => {
    if (!openAt || mobile) return;
    const away = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [openAt, mobile]);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const nodes = menuItems();
    const at = nodes.indexOf(document.activeElement as HTMLElement);
    const go = (i: number) => {
      event.preventDefault();
      nodes[(i + nodes.length) % nodes.length]?.focus();
    };
    if (event.key === "ArrowDown") go(at + 1);
    else if (event.key === "ArrowUp") go(at < 0 ? -1 : at - 1);
    else if (event.key === "Home") go(0);
    else if (event.key === "End") go(nodes.length - 1);
    else if (event.key === "Tab" && !mobile) close();
  }

  const list = (
    <div
      ref={menu}
      role="menu"
      tabIndex={-1}
      id={menuId}
      aria-label={name}
      className="overflow-menu-list"
      onKeyDown={onKeyDown}
      onClickCapture={(event) => {
        const disabledItem =
          event.target instanceof Element &&
          event.target.closest('[role="menuitem"][aria-disabled="true"]');
        if (disabledItem) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
      onClick={(event) => {
        // Dismiss after the item runs. Closing the sheet during capture can
        // remove the target before its click handler receives the event.
        if (
          event.target instanceof Element &&
          event.target.closest('[role="menuitem"]')
        )
          close();
      }}
    >
      {Children.map(items, (item) =>
        cloneElement(item, {
          role: "menuitem",
          tabIndex: -1,
          className: `overflow-menu-item ${item.props.className ?? ""}`.trim(),
        }),
      )}
    </div>
  );

  return (
    <div className="overflow-menu" ref={root}>
      <button
        type="button"
        ref={trigger}
        className="overflow-menu-trigger"
        aria-label={name}
        aria-haspopup="menu"
        aria-expanded={!!openAt}
        aria-controls={openAt ? menuId : undefined}
        onClick={() => (openAt ? close() : setOpenAt("first"))}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          setOpenAt(event.key === "ArrowDown" ? "first" : "last");
        }}
      >
        <Icon name="more" />
      </button>
      {openAt && !mobile && <div className="overflow-menu-popover">{list}</div>}
      {openAt && mobile && (
        <dialog
          ref={dialog}
          className="overflow-menu-sheet"
          aria-labelledby={titleId}
          onCancel={(event) => {
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        >
          <div className="overflow-menu-sheet-head">
            <h2 id={titleId}>{name}</h2>
            <CloseButton onClick={() => close()} />
          </div>
          {list}
        </dialog>
      )}
    </div>
  );
}
