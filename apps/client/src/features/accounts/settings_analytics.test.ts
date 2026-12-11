import { beforeEach, expect, it, vi } from "vitest";

const posthog = vi.hoisted(() => ({
  identify: vi.fn(),
  capture: vi.fn(),
  opt_in_capturing: vi.fn(),
  opt_out_capturing: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: posthog }));

import {
  configureAnalytics,
  setAnalyticsConsent,
  trackSettingChanged,
  trackSettingSaveFailed,
  trackSettingsSectionViewed,
} from "../../lib/analytics";

const id = "11111111-1111-4111-8111-111111111111";
const common = {
  distinct_id: id,
  platform: "web",
  app_version: "test",
  source: "client",
};
beforeEach(() => {
  vi.clearAllMocks();
  posthog.has_opted_out_capturing.mockReturnValue(false);
  configureAnalytics({
    learnerId: id,
    optedOut: false,
    platform: "web",
    appVersion: "test",
  });
});

it("sends the three settings events with closed properties only", () => {
  trackSettingsSectionViewed("learning", "legacy_hash");
  trackSettingChanged("reminder_enabled", "notifications");
  trackSettingSaveFailed("time_zone", "learning");
  expect(posthog.capture.mock.calls).toEqual([
    [
      "settings_section_viewed",
      { ...common, section: "learning", entry: "legacy_hash" },
    ],
    [
      "setting_changed",
      { ...common, setting_id: "reminder_enabled", section: "notifications" },
    ],
    [
      "setting_save_failed",
      { ...common, setting_id: "time_zone", section: "learning" },
    ],
  ]);
});

it("drops values outside the closed lists", () => {
  trackSettingsSectionViewed("/settings/x" as never, "tab");
  trackSettingsSectionViewed("about", "https://x" as never);
  trackSettingChanged("Europe/Paris" as never, "learning");
  trackSettingSaveFailed("narration", "secret" as never);
  expect(posthog.capture).not.toHaveBeenCalled();
});

it("sends nothing after opt-out", () => {
  setAnalyticsConsent(false);
  trackSettingsSectionViewed("privacy", "tab");
  trackSettingChanged("analytics_opt_out", "privacy");
  trackSettingSaveFailed("analytics_opt_out", "privacy");
  expect(posthog.capture).not.toHaveBeenCalled();
});
