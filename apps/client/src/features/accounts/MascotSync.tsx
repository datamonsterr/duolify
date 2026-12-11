import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import { useUiPreferences } from "../design/localization/Preferences";
import { readLearnerSettings } from "./learner-settings";
import { session } from "./session";

/** Restores the Learner's saved guide and motion choices once per sign-in. */
export function MascotSync() {
  useSyncExternalStore(session.subscribe, session.snapshot);
  const owner = session.current()?.id;
  const signedIn = Boolean(owner && !session.expired());
  const { restoreMotion } = useUiPreferences();
  const applyMotion = useEffectEvent(restoreMotion);
  useEffect(() => {
    if (!signedIn || !navigator.onLine) return;
    let active = true;
    void readLearnerSettings()
      .then((settings) => {
        if (active && session.current()?.id === owner)
          applyMotion(settings.motion === "reduce");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [owner, signedIn]);
  return null;
}
