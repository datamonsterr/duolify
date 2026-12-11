import type { HTMLAttributes } from "react";

export type LayoutGap = 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12 | 16;

export type StackProps = HTMLAttributes<HTMLElement> & {
  as?: keyof HTMLElementTagNameMap;
  gap?: LayoutGap;
};

export function Stack({
  as: Element = "div",
  gap = 3,
  className = "",
  ...props
}: StackProps) {
  return (
    <Element
      {...props}
      className={`layout-stack layout-gap-${gap} ${className}`.trim()}
    />
  );
}
