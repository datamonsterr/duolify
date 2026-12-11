import { trackNavigation } from "../../lib/analytics";
import { AppLink } from "../../lib/navigation";
import { Cluster } from "../design/layout";
import { useUiPreferences } from "../design/localization/Preferences";
import "./sub-nav.css";

const sections = {
  friends: [
    { id: "friends", to: "/friends", label: "nav.friends" },
    { id: "leagues", to: "/leagues", label: "nav.leagues" },
  ],
  notes: [
    { id: "notes", to: "/notes", label: "nav.notes_short" },
    { id: "bookmarks", to: "/bookmarks", label: "nav.bookmarks" },
  ],
} as const;
type Section = keyof typeof sections;

/** The two pages under one primary destination: Friends | Leagues, Notes | Bookmarks. */
export function SubNav<S extends Section>({
  section,
  current,
}: {
  section: S;
  current: (typeof sections)[S][number]["id"];
}) {
  const { t } = useUiPreferences();
  return (
    <nav className="sub-nav" aria-label={t("shell.sections")}>
      <Cluster>
        {sections[section].map((item) => (
          <AppLink
            key={item.id}
            href={item.to}
            aria-current={item.id === current ? "page" : undefined}
            onClick={() => trackNavigation(item.id, "sub_nav")}
          >
            {t(item.label)}
          </AppLink>
        ))}
      </Cluster>
    </nav>
  );
}
