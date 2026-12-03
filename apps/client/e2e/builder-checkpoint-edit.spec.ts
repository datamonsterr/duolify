import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

test("builder_checkpoint_edit", async ({ page, request }) => {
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
  const panel = page.getByRole("complementary", {
    name: "Progress and preview",
  });
  const bar = panel.getByRole("progressbar", { name: "Builder progress" });

  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(
    panel.getByText("1/10").filter({ visible: true }).first(),
  ).toBeVisible();

  // Answer guided questions and details.
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
  await expect(
    panel.getByText("3/10").filter({ visible: true }).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await expect(
    panel.getByText("7/10").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(bar).toHaveAttribute("aria-valuenow", "70");
  const guided = panel.getByRole("group", { name: /1 · Guided questions/ });
  const details = panel.getByRole("group", { name: /2 · Details/ });
  await expect(guided).toContainText("Just for fun");
  await expect(details).toContainText("1 month · 4 days/week");
  await expect(details).not.toContainText("Re-check plan");

  // Revisit group 1 and change the purpose.
  await guided.getByRole("button", { name: "Revisit" }).click();
  await page.getByRole("button", { name: "For work" }).click();
  await page.getByRole("button", { name: /Continue/ }).click();

  // Details checkpoints are stale, counts drop, receipts agree.
  await expect(guided).toContainText("For work");
  await expect(details.getByText("Re-check plan").first()).toBeVisible();
  await expect(
    panel.getByText("3/10").filter({ visible: true }).first(),
  ).toBeVisible();
  await expect(bar).toHaveAttribute("aria-valuenow", "30");
  await expect(
    page.locator(".bb-receipt", { hasText: "1 month" }),
  ).toContainText("Re-check");

  // Reopen details from its row, re-confirm, and the marker clears.
  await details.getByRole("button", { name: "Reopen Duration & pace" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await expect(details.getByText("Re-check plan")).toHaveCount(0);
  await expect(
    panel.getByText("7/10").filter({ visible: true }).first(),
  ).toBeVisible();

  // Counts survive a reload.
  await page.reload();
  await expect(bar).toHaveAttribute("aria-valuenow", "70");
});
