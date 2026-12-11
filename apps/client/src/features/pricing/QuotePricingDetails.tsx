import { type ReactNode, useEffect } from "react";
import { exposePricing, trackQuoteShown } from "../../lib/analytics";
import { useUiPreferences } from "../design/localization/Preferences";
import { PricingDetails } from "./PricingDetails";
import type { ActionQuote } from "./quotes";

export function QuotePricingDetails({
  quote,
  feature,
  currency,
  children,
}: {
  quote: Pick<ActionQuote, "id" | "pricing_version" | "effective_from">;
  feature?: string;
  currency?: string;
  children?: ReactNode;
}) {
  const { t, date } = useUiPreferences();
  const { id, pricing_version: version, effective_from: effectiveFrom } = quote;
  useEffect(() => {
    if (feature)
      trackQuoteShown({ quote_id: id, feature, pricing_version: version });
    exposePricing(version, "quote", id);
  }, [id, feature, version]);
  return (
    <PricingDetails key={id}>
      <p>
        {t(currency ? "pricing.original_terms" : "pricing.version")}{" "}
        <bdi>{version}</bdi>
        {currency && (
          <>
            {" "}
            · <bdi>{currency}</bdi>
          </>
        )}
      </p>
      {effectiveFrom && Number.isFinite(Date.parse(effectiveFrom)) && (
        <p>
          {t("pricing.effective")}{" "}
          <time dateTime={effectiveFrom}>
            {date(new Date(effectiveFrom), "UTC")}
          </time>
        </p>
      )}
      {children}
    </PricingDetails>
  );
}
