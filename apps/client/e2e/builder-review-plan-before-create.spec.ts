import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB11: the plan card shows the saved plan, "Why this plan" is a short expandable list, the
// outline fills the preview panel, Create costs nothing, and Change details returns to details.
test("builder_review_plan_before_create", async ({ page, request }) => {
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_builder", "on"),
  );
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
  await page.getByRole("button", { name: "Make a plan" }).click();

  // Card: numbered steps with status chips and the saved counts.
  await expect(page.getByText("My plan")).toBeVisible();
  await expect(page.getByText(/\d+ of 5 done/)).toBeVisible();
  await expect(
    page.getByText(/\d+ units? · \d+ lessons?/).first(),
  ).toBeVisible();

  // Why this plan: collapsed by default, at most three bullets.
  const why = page.getByRole("button", { name: "Why this plan" });
  await expect(why).toHaveAttribute("aria-expanded", "false");
  await why.click();
  await expect(why).toHaveAttribute("aria-expanded", "true");
  const bullets = page.locator(".plan-card-why li");
  expect(await bullets.count()).toBeGreaterThan(0);
  expect(await bullets.count()).toBeLessThanOrEqual(3);

  // Outline in the preview panel: units with lesson counts.
  const outline = page.getByRole("region", { name: "Course outline" });
  await expect(outline).toBeVisible();
  await expect(outline.getByText(/\d+ lessons?/).first()).toBeVisible();

  // Create costs nothing and never quotes a price.
  await expect(
    page.getByText(/You are charged only when you approve/),
  ).toBeVisible();
  await expect(page.getByText("Up to 55 credits")).toHaveCount(0);

  // Change details returns to the details step.
  await page.getByRole("button", { name: "Change details" }).click();
  await expect(page.getByRole("button", { name: "Make a plan" })).toBeVisible();
});
