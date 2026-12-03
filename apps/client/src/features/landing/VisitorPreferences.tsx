import type { ReactNode } from "react";
import {
  UiPreferencesProvider,
  type PreferenceAdapter,
} from "../design/localization/Preferences";
import { resolveLocale } from "../design/localization/messages";

/** Signed-out visitor preferences (landing, shared course preview): browser language, then the visitor's own choice. */
export function VisitorPreferences({ children }: { children: ReactNode }) {
  return (
    <UiPreferencesProvider
      adapter={landingPreferences}
      initialPreferences={{ locale: resolveLocale(navigator.language) }}
    >
      {children}
    </UiPreferencesProvider>
  );
}
const landingPreferences: PreferenceAdapter = {
  load: () => {
    try {
      return JSON.parse(
        localStorage.getItem("duolify.landing-prefs") ?? "null",
      );
    } catch {
      return null;
    }
  },
  save: (value: unknown) => {
    try {
      localStorage.setItem("duolify.landing-prefs", JSON.stringify(value));
    } catch {
      /* The choice stays for this visit. */
    }
  },
  clear: () => {
    try {
      localStorage.removeItem("duolify.landing-prefs");
    } catch {
      /* Nothing stored. */
    }
  },
};
