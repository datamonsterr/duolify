import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Settings } from "./Settings";
import { emptySettings, profileApi } from "./learner-context";
import { UiPreferencesProvider } from "../design/localization/Preferences";

const analytics = vi.hoisted(() => ({
  setAnalyticsConsent: vi.fn(),
  trackAppearanceChanged: vi.fn(),
  trackAppearance: vi.fn(),
  trackPreference: vi.fn(),
  trackSettingChanged: vi.fn(),
  trackSettingSaveFailed: vi.fn(),
  trackSettingsSectionViewed: vi.fn(),
}));
vi.mock("../../lib/analytics", () => analytics);
vi.mock("./learner-context", async (load) => {
  const actual = await load<typeof import("./learner-context")>();
  return {
    ...actual,
    profileApi: {
      read: vi.fn(),
      commit: vi.fn(),
      readSettings: vi.fn(),
      saveSettings: vi.fn(),
    },
  };
});

const profile = {
  ...emptySettings(),
  learner_id: "11111111-1111-4111-8111-111111111111",
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.removeItem("duolify.analytics-opt-out");
  vi.mocked(profileApi.readSettings).mockResolvedValue(profile);
  vi.mocked(profileApi.saveSettings).mockImplementation(async (fields) => ({
    ...profile,
    ...fields,
  }));
});

it("loads saved settings and applies analytics consent on change", async () => {
  render(<Settings section="privacy" />);
  const consent = await screen.findByRole("checkbox", { name: "Analytics" });
  expect(consent).toBeChecked();
  fireEvent.click(consent);
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenLastCalledWith({
      analytics_opt_out: true,
    }),
  );
  expect(analytics.setAnalyticsConsent).toHaveBeenCalledWith(false);
  expect(await screen.findByText("Saved")).toBeVisible();
});

it("emits only the stable appearance value after an opted-in save", async () => {
  render(<Settings section="appearance" />);
  fireEvent.click(await screen.findByRole("radio", { name: "Dark" }));
  await waitFor(() =>
    expect(analytics.trackAppearanceChanged).toHaveBeenCalledWith("dark"),
  );
});

it("saves reduced motion through account settings", async () => {
  render(
    <UiPreferencesProvider>
      <Settings section="appearance" />
    </UiPreferencesProvider>,
  );
  fireEvent.click(await screen.findByLabelText("Reduce motion"));
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenCalledWith({ motion: "reduce" }),
  );
  await waitFor(() =>
    expect(document.documentElement.dataset.motion).toBe("reduce"),
  );
});

it("translates the settings heading and sessions link for Arabic accounts", async () => {
  render(
    <UiPreferencesProvider initialPreferences={{ locale: "ar" }}>
      <Settings section="account" />
    </UiPreferencesProvider>,
  );
  await screen.findByRole("heading", { name: "الإعدادات" });
  expect(
    await screen.findByRole("link", { name: "إدارة الجلسات" }),
  ).toHaveAttribute("href", "/settings/sessions");
});

it("applies a chosen language to the app, right to left for Arabic", async () => {
  render(
    <UiPreferencesProvider>
      <Settings section="learning" />
    </UiPreferencesProvider>,
  );
  fireEvent.click(await screen.findByRole("radio", { name: "العربية" }));
  expect(
    await screen.findByRole("heading", { name: "الإعدادات" }),
  ).toBeVisible();
  expect(document.documentElement.dir).toBe("rtl");
});
