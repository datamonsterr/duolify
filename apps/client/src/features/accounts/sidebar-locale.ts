import type { Locale } from "../design/localization/messages";
import { session } from "./session";

export type SidebarLocaleChange = {
  scope: number;
  locale: Locale;
  failed: boolean;
};
let pendingSidebarLocale: SidebarLocaleChange | null = null;
const localeListeners = new Set<() => void>();

function currentSidebarLocale() {
  return pendingSidebarLocale?.scope === session.accountScope()
    ? pendingSidebarLocale
    : null;
}
function setSidebarLocale(change: SidebarLocaleChange | null) {
  pendingSidebarLocale = change;
  localeListeners.forEach((listener) => listener());
}

/** The saved settings, `null` when the write failed, `undefined` when a newer choice replaced it. */
async function persistSidebarLocale(change: SidebarLocaleChange) {
  try {
    const { profileApi } = await import("./learner-context");
    if (currentSidebarLocale() !== change) return;
    const saved = await profileApi.saveSettings(
      { locale: change.locale },
      change,
    );
    if (currentSidebarLocale() === change) setSidebarLocale(null);
    return saved;
  } catch {
    if (currentSidebarLocale() === change)
      setSidebarLocale({ ...change, failed: true });
    return null;
  }
}

export const sidebarLocale = {
  current: currentSidebarLocale,
  clear() {
    if (currentSidebarLocale()) setSidebarLocale(null);
  },
  subscribe(listener: () => void) {
    localeListeners.add(listener);
    return () => {
      localeListeners.delete(listener);
    };
  },
  /** Saves the choice to the account. Returns undefined when nobody is signed in. */
  choose(locale: Locale) {
    if (!session.current()) return;
    const change = {
      scope: session.accountScope(),
      locale,
      failed: !navigator.onLine,
    };
    setSidebarLocale(change);
    return change.failed ? Promise.resolve(null) : persistSidebarLocale(change);
  },
  retry() {
    const change = currentSidebarLocale();
    if (!change?.failed || !navigator.onLine) return;
    sidebarLocale.choose(change.locale);
  },
};
