import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

test("builder_guided_details_receipts", async ({ page, request }) => {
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

  // Topic handoff: the first message becomes the topic.
  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("Astronomy").first()).toBeVisible();

  // Purpose is single and submits at once.
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
  const guided = page.locator(".bb-receipt", {
    hasText: "Purpose: Just for fun",
  });
  await expect(guided).toContainText("Topics: The basics, History");

  // Details: live estimate follows duration and days.
  await page.getByRole("button", { name: "3 months" }).click();
  await page.getByRole("button", { name: "10 min" }).click();
  for (let i = 0; i < 3; i++)
    await page.getByRole("button", { name: "More days" }).click();
  await expect(page.getByLabel("Days a week")).toHaveText("7");
  await page.getByRole("button", { name: "More days" }).click({ force: true });
  await expect(page.getByLabel("Days a week")).toHaveText("7");
  await expect(page.getByText("About 76 lessons").first()).toBeVisible();
  await page.getByRole("button", { name: "Quick quizzes" }).click();
  await page.getByRole("button", { name: "Continue · 1 picked" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  const details = page.locator(".bb-receipt", { hasText: "3 months · 7" });
  await expect(details).toContainText("10 min lessons");
  await expect(details).not.toContainText("Re-check");

  // Every answer survives a reload.
  await page.reload();
  await expect(guided).toBeVisible();
  await expect(details).toBeVisible();

  // Editing an upstream answer marks the confirmation for re-check and keeps later answers.
  await guided.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("button", { name: "For work" }).click();
  await page.getByRole("button", { name: /Continue/ }).click();
  await expect(
    page.locator(".bb-receipt", { hasText: "Purpose: For work" }),
  ).toBeVisible();
  await expect(details).toContainText("Re-check");
  await expect(details).toContainText("3 months · 7");
});
