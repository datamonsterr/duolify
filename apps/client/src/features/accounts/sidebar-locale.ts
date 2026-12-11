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

async function persistSidebarLocale(change: SidebarLocaleChange) {
  try {
    const { profileApi } = await import("./learner-context");
    if (currentSidebarLocale() !== change) return;
    await profileApi.saveSettings({ locale: change.locale }, change);
    if (currentSidebarLocale() === change) setSidebarLocale(null);
  } catch {
    if (currentSidebarLocale() === change)
      setSidebarLocale({ ...change, failed: true });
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
  choose(locale: Locale) {
    if (!session.current()) return;
    const change = {
      scope: session.accountScope(),
      locale,
      failed: !navigator.onLine,
    };
    setSidebarLocale(change);
    if (!change.failed) void persistSidebarLocale(change);
  },
  retry() {
    const change = currentSidebarLocale();
    if (!change?.failed || !navigator.onLine) return;
    sidebarLocale.choose(change.locale);
  },
};
