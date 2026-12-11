import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

test("builder_details_to_plan", async ({ page, request }) => {
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_builder", "on"),
  );
  // The session API is the real one; the browser's API base is not the e2e server.
  await page.route("**/v1/builder-sessions**", async (route) => {
    const original = route.request();
    const target = new URL(original.url());
    target.host = new URL(apiBase).host;
    const headers = original.headers();
    delete headers.origin;
    await route.fulfill({
      response: await request.fetch(target.href, {
        method: original.method(),
        headers,
        data: original.postData() ?? undefined,
      }),
    });
  });
  await page.goto("/courses/create");

  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();

  // The estimate chip and the generated plan come from one policy.
  const duration = page.getByRole("button", { name: "3 months" });
  await duration.click();
  await expect(duration).toHaveAttribute("aria-pressed", "true");
  const days = page.getByRole("status", { name: "Days a week" });
  for (const count of [5, 6, 7]) {
    await page.getByRole("button", { name: "More days" }).click();
    await expect(days).toHaveText(String(count));
  }
  await expect(page.getByText("About 76 lessons").first()).toBeVisible();
  await page.getByRole("button", { name: "Make a plan" }).click();

  // The real API confirmed the brief and the mock Engine planned it.
  await expect(page.getByText(/\d+ units · 76 lessons/)).toBeVisible();
  await page.reload();
  await expect(page.getByText(/\d+ units · 76 lessons/)).toBeVisible();

  // Changing details reopens them; a new schedule yields a new plan.
  await page.getByRole("button", { name: "Change details" }).click();
  await page.getByRole("button", { name: "1 month" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await expect(page.getByText(/\d+ units · 25 lessons/)).toBeVisible();
});
