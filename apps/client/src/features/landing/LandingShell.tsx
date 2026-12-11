import type { ComponentProps } from "react";
import { Landing } from "./Landing";

export function LandingShell(props: ComponentProps<typeof Landing>) {
  return <Landing {...props} />;
}
