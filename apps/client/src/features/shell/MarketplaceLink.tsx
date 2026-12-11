import { trackNavigation } from "../../lib/analytics";
import { useMarketplaceEnabled } from "../../lib/features";
import { AppLink } from "../../lib/navigation";
import { Icon } from "../design/Icon";
import { useUiPreferences } from "../design/localization/Preferences";
import "./hub-links.css";

/** The Marketplace entry on Courses; it exists only while the release flag is on (E15-07). */
export function MarketplaceLink() {
  const { t } = useUiPreferences();
  if (!useMarketplaceEnabled()) return null;
  return (
    <div className="hub-links">
      <AppLink
        href="/marketplace"
        onClick={() => trackNavigation("marketplace", "sub_nav")}
      >
        <Icon name="globe" />
        <span>{t("nav.marketplace")}</span>
        <Icon name="chevron" className="row-chevron" />
      </AppLink>
    </div>
  );
}
