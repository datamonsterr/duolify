// Settings sections have their own paths (openspec ux-information-architecture,
// "Settings deep links"). API-mocked.
import { expect, test, type Page } from "./native-store-fixture";

const learner = {
  id: "10000000-0000-4000-8000-000000000001",
  display_name: "Learner",
  locale: "en",
  time_zone: "UTC",
  background: "",
  analytics_opt_out: true,
  welcome_state: "completed",
  tour_state: "completed",
};

async function seed(page: Page) {
  await page.addInitScript(() =>
    sessionStorage.setItem(
      "duolify.native-store-fixture",
      JSON.stringify({
        access_token: "links-access",
        refresh_token: "links-refresh",
        expires_in: 900,
      }),
    ),
  );
  await page.route("**/v1/**", (route) => route.fulfill({ json: [] }));
  await page.route("**/v1/me", (route) => route.fulfill({ json: learner }));
  let settings: Record<string, unknown> = {
    learner_id: learner.id,
    analytics_opt_out: true,
    appearance: "system",
    motion: "system",
    narration: true,
    narration_speed: 1,
    captions: true,
    text_size: 1,
    ui_sounds: false,
    haptics: "system",
    locale: "en",
    time_zone: "UTC",
    daily_minutes: null,
    daily_xp: null,
    reminder_enabled: false,
    reminder_time: "",
    fullscreen_on_rotate: true,
    autoplay: true,
    auto_send_after_dictation: true,
    single_key_shortcuts: true,
  };
  await page.route("**/v1/me/settings", (route) => {
    if (route.request().method() !== "GET")
      settings = { ...settings, ...route.request().postDataJSON()?.fields };
    return route.fulfill({ json: settings });
  });
}

const heading = (page: Page) =>
  page.getByRole("heading", { level: 1, name: "Settings", exact: true });

for (const viewport of [
  { name: "desktop", width: 1440, height: 900 },
  { name: "phone", width: 390, height: 844 },
]) {
  test.describe(viewport.name, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("a section link opens that section, and its change survives reload", async ({
      page,
    }) => {
      await seed(page);
      await page.goto("/settings/notifications");
      await expect(heading(page)).toBeVisible();
      const reminders = page.getByRole("checkbox", { name: "Reminders" });
      await expect(reminders).not.toBeChecked();
      await reminders.check();
      await expect(page.getByText("Saved", { exact: true })).toBeVisible();
      await page.reload();
      await expect(reminders).toBeChecked();
    });

    test("a legacy hash redirects to the section path", async ({ page }) => {
      await seed(page);
      await page.goto("/settings#goals");
      await expect(page).toHaveURL(/\/settings\/learning$/);
      await expect(
        page.getByRole("checkbox", { name: "Narration" }),
      ).toBeVisible();
    });
  });
}

test("phone Back closes a section and returns to the list", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  await page.goto("/settings");
  const list = page.getByRole("navigation", { name: "Settings", exact: true });
  await expect(list.getByRole("link")).toHaveCount(7);
  await list.getByRole("link", { name: "About", exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/about$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(list).toBeVisible();
});

test("desktop Settings shows Account first", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await seed(page);
  await page.goto("/settings");
  await expect(
    page.getByRole("link", { name: "Account", exact: true }).last(),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("link", { name: "Manage sessions" }),
  ).toBeVisible();
});
