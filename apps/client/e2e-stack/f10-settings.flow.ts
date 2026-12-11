import { expect, signUp, test, uniqueEmail } from "./stack";

test.use({ flowId: "F10" });

test(
  "F10 settings: appearance, language and analytics consent persist",
  {
    annotation: {
      type: "flow",
      description: "F10 Settings: appearance, language, analytics consent",
    },
  },
  async ({ page, flow }) => {
    await signUp(page, uniqueEmail("f10"), undefined, "/settings");
    await page.goto("/settings");
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: "Settings", level: 1 }),
    ).toBeVisible();
    const tabs = main.getByRole("navigation", { name: "Settings" });
    // Every control saves itself; each section announces it.
    const saved = main.getByRole("status").filter({ hasText: /^Saved$/ });
    const dark = main.getByRole("radio", { name: "Dark" });
    const analytics = main.getByRole("checkbox", { name: "Analytics" });
    await flow.step("settings");

    await tabs.getByRole("link", { name: "Appearance" }).click();
    await expect(page).toHaveURL(/\/settings\/appearance$/);
    await dark.click();
    await expect(saved).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await flow.step("dark appearance saved");

    await tabs.getByRole("link", { name: "Privacy & data" }).click();
    await expect(analytics).toBeChecked();
    await analytics.uncheck();
    await expect(saved).toBeVisible();
    await flow.step("analytics consent off");

    // Saved on the account: a reload reads them back from the API.
    await page.reload();
    await expect(analytics).not.toBeChecked();
    await page.goto("/settings/appearance");
    await expect(dark).toBeChecked();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await flow.step("settings after reload");

    await page.goto("/settings/learning");
    const stored = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/v1/me/settings" &&
        response.request().method() === "POST",
    );
    await main.getByRole("radio", { name: "العربية" }).click();
    expect((await stored).ok()).toBe(true);
    const arabicHeading = page.getByRole("heading", {
      name: "الإعدادات",
      level: 1,
    });
    await expect(arabicHeading).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await flow.step("arabic, right to left");

    await page.reload();
    await expect(arabicHeading).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await expect(main.getByRole("radio", { name: "العربية" })).toBeChecked();
    await flow.step("arabic after reload");
  },
);
