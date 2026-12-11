import { trackNavigation } from "../../lib/analytics";
import { AppLink } from "../../lib/navigation";
import { Icon } from "../design/Icon";
import { useUiPreferences } from "../design/localization/Preferences";
import { ModerationNoticesLink } from "../sharing/ModerationNoticesLink";
import "./hub-links.css";

const rows = [
  { id: "credits", to: "/credits", icon: "gem" },
  { id: "settings", to: "/settings", icon: "settings" },
] as const;

/** The pages reached from Profile, as one bordered list of rows. */
export function ProfileHub() {
  const { t } = useUiPreferences();
  return (
    <nav className="hub-links" aria-label={t("shell.account")}>
      {rows.map((row) => (
        <AppLink
          key={row.id}
          href={row.to}
          onClick={() => trackNavigation(row.id, "profile_hub")}
        >
          <Icon name={row.icon} />
          <span>{t(`nav.${row.id}`)}</span>
          <Icon name="chevron" className="row-chevron" />
        </AppLink>
      ))}
      <ModerationNoticesLink />
    </nav>
  );
}
