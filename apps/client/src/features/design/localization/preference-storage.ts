import type { PreferenceAdapter, Preferences } from "./Preferences";

export function accountPreferences(
  learnerId: string,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> = localStorage,
): PreferenceAdapter {
  const key = `duolify.preferences:${learnerId}`;
  return {
    load: () => {
      try {
        const value = JSON.parse(storage.getItem(key) ?? "null");
        if (!value || typeof value !== "object") return null;
        const { appearance, reduceMotion } = value as Partial<Preferences>;
        return { appearance, reduceMotion };
      } catch {
        return null;
      }
    },
    save: (value) => {
      try {
        storage.setItem(
          key,
          JSON.stringify({
            appearance: value.appearance,
            reduceMotion: value.reduceMotion,
          }),
        );
      } catch {
        // The choice still applies for this visit.
      }
    },
    clear: () => {
      try {
        storage.removeItem(key);
      } catch {
        // Nothing stored.
      }
    },
  };
}
