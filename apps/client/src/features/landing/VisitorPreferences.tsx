import type { ReactNode } from "react";
import {
  UiPreferencesProvider,
  type PreferenceAdapter,
} from "../design/localization/Preferences";
import { resolveLocale } from "../design/localization/messages";

/** Signed-out visitor preferences shared by landing, sign-in and share preview. */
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

/** Save the visitor's locale for a new account whose locale is still the default. */
export async function handoffVisitorLocale(
  accountLocale: string | undefined,
  saveLocale: (locale: "en" | "ar") => Promise<unknown>,
) {
  const visitor = landingPreferences.load() as { locale?: unknown } | null;
  const locale = visitor?.locale === "ar" ? "ar" : "en";
  const accountIsDefault = !accountLocale || /^en(?:-|$)/i.test(accountLocale);
  if (!accountIsDefault || locale !== "ar") {
    landingPreferences.clear();
    return;
  }
  try {
    await saveLocale(locale);
    landingPreferences.clear();
  } catch {
    // Sign-in must continue; keep the choice for a later retry.
  }
}
