import type { ComponentProps } from "react";
import { Landing } from "./Landing";
import { VisitorPreferences } from "./VisitorPreferences";

export function LandingShell(props: ComponentProps<typeof Landing>) {
  return (
    <VisitorPreferences>
      <Landing {...props} />
    </VisitorPreferences>
  );
}
