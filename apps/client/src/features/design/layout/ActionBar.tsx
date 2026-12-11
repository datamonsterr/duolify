import {
  Children,
  isValidElement,
  useEffect,
  useRef,
  type ComponentProps,
  type HTMLAttributes,
  type ReactElement,
} from "react";
import { Button } from "../Button";
import { atMostOnePrimary } from "../humanFactors";
import { OverflowMenu } from "./OverflowMenu";

type PrimaryButton = ReactElement<
  ComponentProps<typeof Button> & { variant?: "primary" },
  typeof Button
>;

export type ActionBarProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> & {
  /** Omit when the current state has no next step to push. */
  primary?: PrimaryButton;
  secondary?: readonly ReactElement<HTMLAttributes<HTMLElement>>[];
  overflow?: readonly ReactElement<HTMLAttributes<HTMLElement>>[];
  overflowLabel?: string;
};

const maxInlineSecondaries = 2;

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
      primary !== undefined &&
      (!isValidElement(primary) ||
        primary.type !== Button ||
        (primary.props.variant !== undefined &&
          primary.props.variant !== "primary"))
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
      {extra.length > 0 && <OverflowMenu items={extra} label={overflowLabel} />}
      {primary}
    </div>
  );
}
