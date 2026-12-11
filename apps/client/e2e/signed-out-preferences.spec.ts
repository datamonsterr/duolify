import { expect, test } from "@playwright/test";

const learner = {
  id: "visitor-locale-learner",
  email: "visitor@example.test",
  username: "visitor",
  display_name: "Visitor",
  locale: "en",
  time_zone: "UTC",
  setup_completed: true,
};

test("visitor locale follows sign-in and share preview, then saves to the account", async ({
  page,
}) => {
  const settingsWrites: unknown[] = [];
  const apiCalls: string[] = [];
  let account = { ...learner };
  await page.addInitScript(() => {
    (window as Window & { turnstile?: unknown }).turnstile = {
      render(
        _node: HTMLElement,
        options: { action: string; callback: (proof: string) => void },
      ) {
        if (options.action !== "share_preview")
          queueMicrotask(() => options.callback("mock-proof"));
        return "mock-widget";
      },
      remove() {},
    };
  });
  await page.route("**/v1/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    apiCalls.push(`${request.method()} ${url.pathname}`);
    if (url.pathname === "/v1/auth/refresh")
      return route.fulfill({ status: 401, json: { error: "signed out" } });
    if (url.pathname === "/v1/auth/turnstile/config")
      return route.fulfill({ json: { enabled: true, site_key: "mock-key" } });
    if (url.pathname === "/v1/auth/sso/config")
      return route.fulfill({ json: { enabled: false } });
    if (url.pathname === "/v1/public/shares/example-token")
      return route.fulfill({
        json: {
          course_id: "course-example",
          title: "Example course",
          description: "A shared learning course.",
          version: 1,
          lesson_count: 1,
          generated_lesson_count: 1,
          creator: { username: "creator", display_name: "Creator" },
          outline: [],
          sample_slides: [],
          enrollment_count: 0,
        },
      });
    if (url.pathname === "/v1/auth/code")
      return route.fulfill({ json: { sent: true } });
    if (url.pathname === "/v1/auth/verify")
      return route.fulfill({
        json: {
          access_token: "mock-access-token",
          refresh_token: "mock-refresh-token",
          expires_in: 900,
        },
      });
    if (url.pathname === "/v1/me" && request.method() === "GET")
      return route.fulfill({ json: account });
    if (url.pathname === "/v1/me/settings" && request.method() === "POST") {
      const body = request.postDataJSON();
      settingsWrites.push(body);
      account = { ...account, ...body.fields };
      return route.fulfill({
        json: { ...account, learner_id: learner.id },
      });
    }
    return route.fulfill({ status: 404, json: { error: "unmocked API call" } });
  });

  await page.goto("/");
  await page.getByLabel("Language").selectOption("ar");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.goto("/sign-in");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await page.getByRole("button", { name: "Get started" }).click();
  await expect(
    page.getByText("ما بريدك الإلكتروني؟", { exact: true }),
  ).toBeVisible();

  await page.goto("/c/example-token");
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect(
    page.getByRole("heading", { name: "فتح دورة مشتركة" }),
  ).toBeVisible();

  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Get started" }).click();
  await page.getByLabel("عنوان البريد الإلكتروني").fill("visitor@example.test");
  await page.getByLabel("عنوان البريد الإلكتروني").press("Enter");
  await page.getByLabel("عمري 16 عامًا أو أكثر").check();
  await page.getByRole("button", { name: "أرسل الرمز" }).click();
  await page.getByLabel("رمز الاستخدام لمرة واحدة").fill("123456");
  await page.getByRole("button", { name: "تسجيل الدخول", exact: true }).click();

  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await expect
    .poll(() => settingsWrites)
    .toEqual([{ confirmed: true, fields: { locale: "ar" } }]);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem("duolify.landing-prefs")),
    )
    .toBeNull();
  expect(apiCalls).toContain("POST /v1/me/settings");
});
