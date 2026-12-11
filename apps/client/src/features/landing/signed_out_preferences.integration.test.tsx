import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useUiPreferences } from "../design/localization/Preferences";
import { handoffVisitorLocale, VisitorPreferences } from "./VisitorPreferences";

function LocaleControl() {
  const { preferences, update } = useUiPreferences();
  return (
    <button onClick={() => update({ locale: "ar" })}>
      {preferences.locale}
    </button>
  );
}

beforeEach(() => localStorage.clear());

it("persists the shared visitor locale, applies document direction, and hands it to a default account", async () => {
  render(
    <VisitorPreferences>
      <LocaleControl />
    </VisitorPreferences>,
  );
  fireEvent.click(screen.getByRole("button", { name: "en" }));
  await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
  expect(document.documentElement.lang).toBe("ar");
  expect(
    JSON.parse(localStorage.getItem("duolify.landing-prefs")!).locale,
  ).toBe("ar");

  const saveLocale = vi.fn().mockResolvedValue({ locale: "ar" });
  await handoffVisitorLocale("en", saveLocale);

  expect(saveLocale).toHaveBeenCalledWith("ar");
  expect(localStorage.getItem("duolify.landing-prefs")).toBeNull();
});

it("keeps an existing account locale and clears the visitor preference", async () => {
  localStorage.setItem(
    "duolify.landing-prefs",
    JSON.stringify({ locale: "ar", appearance: "system", reduceMotion: false }),
  );
  const saveLocale = vi.fn().mockResolvedValue({ locale: "fr" });

  await handoffVisitorLocale("fr", saveLocale);

  expect(saveLocale).not.toHaveBeenCalled();
  expect(localStorage.getItem("duolify.landing-prefs")).toBeNull();
});

it("lets sign-in complete if saving the visitor locale fails and keeps it for retry", async () => {
  localStorage.setItem(
    "duolify.landing-prefs",
    JSON.stringify({ locale: "ar", appearance: "system", reduceMotion: false }),
  );
  const saveSettings = vi.fn().mockRejectedValue(new Error("offline"));
  const completeSignIn = vi.fn();

  await handoffVisitorLocale("en", saveSettings);
  completeSignIn();

  expect(saveSettings).toHaveBeenCalledWith("ar");
  expect(completeSignIn).toHaveBeenCalledOnce();
  expect(
    JSON.parse(localStorage.getItem("duolify.landing-prefs")!).locale,
  ).toBe("ar");
});
