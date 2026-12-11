import {
  Children,
  isValidElement,
  useEffect,
  useId,
  useRef,
  type ComponentProps,
  type HTMLAttributes,
  type ReactElement,
} from "react";
import { Button } from "../Button";
import { atMostOnePrimary } from "../humanFactors";
import { useUiPreferences } from "../localization/Preferences";

type PrimaryButton = ReactElement<
  ComponentProps<typeof Button> & { variant?: "primary" },
  typeof Button
>;

export type ActionBarProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> & {
  primary: PrimaryButton;
  secondary?: readonly ReactElement[];
  overflow?: readonly ReactElement[];
  overflowLabel?: string;
};

const maxInlineSecondaries = 2;

function ActionOverflow({
  items,
  label,
}: {
  items: ReactElement[];
  label?: string;
}) {
  const id = useId();
  const { t } = useUiPreferences();
  return (
    <details className="layout-action-bar__overflow">
      <summary id={`${id}-trigger`} aria-controls={id}>
        {label ?? t("nav.more")}
      </summary>
      <div
        id={id}
        role="group"
        aria-labelledby={`${id}-trigger`}
        className="layout-action-bar__menu"
      >
        {Children.toArray(items)}
      </div>
    </details>
  );
}

export function ActionBar({
  primary,
  secondary = [],
  overflow = [],
  overflowLabel,
  className = "",
  ...props
}: ActionBarProps) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!import.meta.env.DEV) return;

    if (
      !isValidElement(primary) ||
      primary.type !== Button ||
      (primary.props.variant !== undefined &&
        primary.props.variant !== "primary")
    ) {
      console.warn("ActionBar expects one primary Button in its primary slot.");
    }
    if (root.current && !atMostOnePrimary(root.current)) {
      console.warn("ActionBar allows at most one primary action.");
    }
  });

  const inline = Children.toArray(secondary.slice(0, maxInlineSecondaries));
  const extra = [...secondary.slice(maxInlineSecondaries), ...overflow];
  return (
    <div
      role="group"
      {...props}
      ref={root}
      className={`layout-action-bar ${className}`.trim()}
    >
      {inline}
      {extra.length > 0 && (
        <ActionOverflow items={extra} label={overflowLabel} />
      )}
      {primary}
    </div>
  );
}
