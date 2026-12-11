import type { HTMLAttributes } from "react";
import type { LayoutGap } from "./Stack";

export type ClusterProps = HTMLAttributes<HTMLDivElement> & {
  gap?: LayoutGap;
  justify?: "start" | "center" | "end" | "between";
  align?: "start" | "center" | "end" | "baseline" | "stretch";
};

export function Cluster({
  gap = 2,
  justify = "start",
  align = "center",
  className = "",
  ...props
}: ClusterProps) {
  return (
    <div
      {...props}
      className={`layout-cluster layout-gap-${gap} layout-justify-${justify} layout-align-${align} ${className}`.trim()}
    />
  );
}
