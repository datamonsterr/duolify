import { useId } from "react";
import { Icon, type IconName } from "../design/Icon";
import { OverflowMenu } from "../design/layout/OverflowMenu";
import { AppLink } from "../../lib/navigation";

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

export function CourseMenu({ items }: { items: CourseMenuItem[] }) {
  const menuId = useId();
  return (
    <OverflowMenu
      label="Course actions"
      items={items.map((item) => {
        const reasonId = `${menuId}-${item.id}-reason`;
        const inner = (
          <>
            <Icon name={item.icon} />
            <span className="overflow-menu-text">
              <span>{item.label}</span>
              {item.disabledReason && (
                <small id={reasonId}>{item.disabledReason}</small>
              )}
            </span>
            {item.hint && !item.disabledReason && (
              <small className="overflow-menu-hint">{item.hint}</small>
            )}
          </>
        );
        return item.href && !item.disabledReason ? (
          <AppLink key={item.id} href={item.href} data-testid={item.testId}>
            {inner}
          </AppLink>
        ) : (
          <button
            key={item.id}
            type="button"
            data-testid={item.testId}
            aria-disabled={item.disabledReason ? true : undefined}
            aria-describedby={item.disabledReason ? reasonId : undefined}
            onClick={item.onSelect}
          >
            {inner}
          </button>
        );
      })}
    />
  );
}
