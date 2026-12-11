import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { narrationChangedEvent } from "../courses/lessonLength";
import { UiPreferencesProvider } from "../design/localization/Preferences";
import { Settings } from "./Settings";
import { emptySettings, profileApi } from "./learner-context";
import { sectionFields, sectionIds, settingNames } from "./settings-sections";

const analytics = vi.hoisted(() => ({
  setAnalyticsConsent: vi.fn(),
  trackAppearance: vi.fn(),
  trackAppearanceChanged: vi.fn(),
  trackPreference: vi.fn(),
  trackPrivacyControl: vi.fn(),
  trackSettingsSectionViewed: vi.fn(),
  trackSettingChanged: vi.fn(),
  trackSettingSaveFailed: vi.fn(),
  trackGuidedChatEvent: vi.fn(),
  trackMascot: vi.fn(),
}));
vi.mock("../../lib/analytics", () => analytics);
vi.mock("./learner-context", async (load) => {
  const actual = await load<typeof import("./learner-context")>();
  return {
    ...actual,
    profileApi: {
      ...actual.profileApi,
      readSettings: vi.fn(),
      saveSettings: vi.fn(),
    },
  };
});

const profile = {
  ...emptySettings(),
  learner_id: "11111111-1111-4111-8111-111111111111",
  reminder_enabled: false,
};
let server = profile;
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  server = profile;
  vi.mocked(profileApi.readSettings).mockResolvedValue(profile);
  vi.mocked(profileApi.saveSettings).mockImplementation(async (fields) => {
    server = { ...server, ...fields } as typeof profile;
    return server;
  });
});
afterEach(() => vi.useRealTimers());

it("saves a toggle at once, announces Saved and reports the field", async () => {
  render(<Settings section="notifications" />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Reminders" }));
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenCalledWith({
      reminder_enabled: true,
    }),
  );
  expect(await screen.findByText("Saved")).toHaveAttribute("role", "status");
  expect(analytics.trackSettingChanged).toHaveBeenCalledWith(
    "reminder_enabled",
    "notifications",
  );
  expect(screen.queryByRole("button", { name: /^Save/ })).toBeNull();
});

it("saves a typed field 600 ms after the last keystroke", async () => {
  render(<Settings section="learning" />);
  const zone = await screen.findByLabelText("Time zone");
  vi.useFakeTimers();
  fireEvent.change(zone, { target: { value: "Europe/Pari" } });
  await act(() => vi.advanceTimersByTimeAsync(400));
  fireEvent.change(zone, { target: { value: "Europe/Paris" } });
  await act(() => vi.advanceTimersByTimeAsync(599));
  expect(profileApi.saveSettings).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(profileApi.saveSettings).toHaveBeenCalledExactlyOnceWith({
    time_zone: "Europe/Paris",
  });
});

it("saves a typed field on blur without waiting", async () => {
  render(<Settings section="notifications" />);
  const time = await screen.findByLabelText("Reminder time");
  fireEvent.change(time, { target: { value: "08:30" } });
  fireEvent.blur(time);
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenCalledWith({
      reminder_time: "08:30",
    }),
  );
});

it("sends a pending typed change when the screen closes", async () => {
  const view = render(<Settings section="learning" />);
  const zone = await screen.findByLabelText("Time zone");
  fireEvent.change(zone, { target: { value: "Europe/Paris" } });
  view.unmount();
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenCalledWith({
      time_zone: "Europe/Paris",
    }),
  );
});

it("keeps the draft after a failed save and retries it", async () => {
  vi.mocked(profileApi.saveSettings).mockRejectedValueOnce(new Error("down"));
  render(<Settings section="notifications" />);
  const reminders = await screen.findByRole("checkbox", { name: "Reminders" });
  fireEvent.click(reminders);
  expect(
    await screen.findByText("Could not save settings. Retry."),
  ).toBeVisible();
  expect(reminders).toBeChecked();
  expect(analytics.trackSettingSaveFailed).toHaveBeenCalledWith(
    "reminder_enabled",
    "notifications",
  );
  expect(analytics.trackSettingChanged).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(await screen.findByText("Saved")).toBeVisible();
  expect(profileApi.saveSettings).toHaveBeenLastCalledWith({
    reminder_enabled: true,
  });
  expect(screen.queryByText("Could not save settings. Retry.")).toBeNull();
});

it("saves the theme on tap and keeps ui_appearance_changed", async () => {
  render(<Settings section="appearance" />);
  const group = await screen.findByRole("radiogroup", { name: "Appearance" });
  expect(within(group).getByRole("radio", { name: "System" })).toBeChecked();
  fireEvent.click(within(group).getByRole("radio", { name: "Dark" }));
  await waitFor(() =>
    expect(analytics.trackAppearanceChanged).toHaveBeenCalledWith("dark"),
  );
  expect(profileApi.saveSettings).toHaveBeenCalledWith({ appearance: "dark" });
});

it("changes the app language in one tap", async () => {
  render(
    <UiPreferencesProvider>
      <Settings section="learning" />
    </UiPreferencesProvider>,
  );
  const group = await screen.findByRole("radiogroup", { name: "Language" });
  fireEvent.click(within(group).getByRole("radio", { name: "العربية" }));
  expect(
    await screen.findByRole("heading", { name: "الإعدادات" }),
  ).toBeVisible();
  expect(document.documentElement.dir).toBe("rtl");
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenCalledWith({ locale: "ar" }),
  );
  expect(await screen.findByText("تم الحفظ")).toBeVisible();
});

it("saves a daily minutes preset in one tap and keeps the chat", async () => {
  render(<Settings section="learning" />);
  const presets = await screen.findByRole("radiogroup", {
    name: "Daily minutes",
  });
  fireEvent.click(within(presets).getByRole("radio", { name: "15" }));
  await waitFor(() =>
    expect(profileApi.saveSettings).toHaveBeenCalledWith({ daily_minutes: 15 }),
  );
  expect(screen.getByRole("button", { name: "Daily goal" })).toBeVisible();
});

it("opts out before saving analytics consent and sends no event for it", async () => {
  render(<Settings section="privacy" />);
  const consent = await screen.findByRole("checkbox", { name: "Analytics" });
  analytics.setAnalyticsConsent.mockClear();
  vi.mocked(profileApi.saveSettings).mockImplementationOnce(async (fields) => {
    expect(analytics.setAnalyticsConsent).toHaveBeenCalledWith(false);
    expect(localStorage.getItem("duolify.analytics-opt-out")).toBe("true");
    return { ...profile, ...fields };
  });
  fireEvent.click(consent);
  expect(await screen.findByText("Saved")).toBeVisible();
  expect(analytics.trackSettingChanged).not.toHaveBeenCalled();
  expect(analytics.setAnalyticsConsent).not.toHaveBeenCalledWith(true);
});

it("refreshes Lesson estimates after a Narration change", async () => {
  const changed = vi.fn();
  window.addEventListener(narrationChangedEvent, changed);
  render(<Settings section="learning" />);
  fireEvent.click(await screen.findByRole("checkbox", { name: "Narration" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(profileApi.saveSettings).toHaveBeenCalledWith({ narration: false });
  window.removeEventListener(narrationChangedEvent, changed);
});

it("reports the viewed section once settings are known", async () => {
  render(<Settings section="appearance" />);
  await waitFor(() =>
    expect(analytics.trackSettingsSectionViewed).toHaveBeenCalledWith(
      "appearance",
      "deep_link",
    ),
  );
  expect(analytics.trackSettingsSectionViewed).toHaveBeenCalledTimes(1);
});

it("shows each field and the tour replay exactly once across the sections", async () => {
  // The fields behind the rollback flag show every settings field directly.
  localStorage.setItem("duolify.guided.rest", "off");
  const found: string[] = [];
  let replays = 0;
  for (const id of sectionIds) {
    const view = render(<Settings section={id} />);
    if (sectionFields[id].length)
      await waitFor(() =>
        expect(
          view.container.querySelector("[data-setting]"),
        ).toBeInTheDocument(),
      );
    found.push(
      ...[...view.container.querySelectorAll("[data-setting]")].map((el) =>
        el.getAttribute("data-setting")!,
      ),
    );
    replays += screen.queryAllByRole("button", {
      name: "Show me around",
    }).length;
    view.unmount();
  }
  expect(found.sort()).toEqual([...settingNames].sort());
  expect(replays).toBe(1);
});

it("marks the screen busy while settings load and while a save is in flight", async () => {
  const view = render(<Settings section="notifications" />);
  const page = view.container.querySelector(".settings-page")!;
  expect(page).toHaveAttribute("aria-busy", "true");
  const reminders = await screen.findByRole("checkbox", { name: "Reminders" });
  expect(page).toHaveAttribute("aria-busy", "false");
  let finish!: () => void;
  vi.mocked(profileApi.saveSettings).mockImplementationOnce(
    (fields) =>
      new Promise((resolve) => {
        finish = () => resolve({ ...profile, ...fields } as typeof profile);
      }),
  );
  fireEvent.click(reminders);
  expect(page).toHaveAttribute("aria-busy", "true");
  await waitFor(() => expect(finish).toBeDefined());
  await act(async () => finish());
  expect(page).toHaveAttribute("aria-busy", "false");
});

it("is not busy once loading has failed", async () => {
  vi.mocked(profileApi.readSettings).mockRejectedValueOnce(new Error("down"));
  const view = render(<Settings section="notifications" />);
  expect(
    await screen.findByText("Could not read settings. Connect and retry."),
  ).toBeVisible();
  expect(view.container.querySelector(".settings-page")).toHaveAttribute(
    "aria-busy",
    "false",
  );
});

it("links billing, about and the open-source notices", async () => {
  const billing = render(<Settings section="billing" />);
  expect(screen.getByRole("link", { name: "Credits wallet" })).toHaveAttribute(
    "href",
    "/credits",
  );
  expect(screen.getByRole("link", { name: "Manage billing" })).toHaveAttribute(
    "href",
    "/credits/billing",
  );
  billing.unmount();
  render(<Settings section="about" />);
  expect(screen.getByText(/^Version \d/)).toBeVisible();
  expect(
    screen.getByRole("link", { name: "Open-source notices" }),
  ).toHaveAttribute("href", "/open-source-notices.html");
});
