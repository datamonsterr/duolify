import type { ReactNode } from "react";
import { useUiPreferences } from "../design/localization/Preferences";
import "./pricing-details.css";

// Support-only facts (pricing version, effective dates) stay out of learner copy.
// Opening the disclosure is the only way to see them; the exposure events do not depend on it.
export function PricingDetails({ children }: { children: ReactNode }) {
  const { t } = useUiPreferences();
  return (
    <details className="pricing-details">
      <summary>{t("pricing.details")}</summary>
      <div className="pricing-details-body">{children}</div>
    </details>
  );
}
