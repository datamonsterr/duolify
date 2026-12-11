import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB12b: the guide chosen in the builder narrates the lesson 1 preview. The Learner creates a guide
// inline, makes a plan and creates the course; the mock Engine echoes the pinned Cast, so the
// preview slide speaker is the chosen guide. Builder and Character calls go to the real API.
test("builder_guide_narrates_preview", async ({ page, request }) => {
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_builder", "on"),
  );
  await page.route(/\/v1\/(builder-sessions|characters)/, async (route) => {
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
  await page.getByRole("button", { name: "Continue · 1 picked" }).click();

  await page.getByRole("button", { name: /Create one/ }).click();
  const tile = (group: string, option: string) =>
    page
      .getByRole("group", { name: group, exact: true })
      .getByRole("radio", { name: option, exact: true })
      .check({ force: true });
  const looksGood = () =>
    page.getByRole("button", { name: "Looks good", exact: true }).click();
  await tile("Kind", "Animal");
  await tile("Species", "Cat");
  await looksGood();
  await tile("Tail", "Fluffy");
  await looksGood();
  await looksGood();
  await page
    .getByRole("textbox", { name: "What's their name?" })
    .fill("Biscuit");
  await page
    .getByRole("region", { name: "Create a character" })
    .getByRole("button", { name: "Send" })
    .click();
  await page.getByRole("radio", { name: "They/them" }).click({ force: true });
  await page.getByRole("button", { name: "Create character" }).click();
  await expect(
    page.getByText("Character created. Nothing was spent."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Done" }).click();
  const guide = page.getByRole("button", { name: /Biscuit/ });
  await expect(guide).toHaveAttribute("aria-pressed", "true");
  await expect(page).toHaveURL(/\/courses\/create/);

  await page.getByRole("button", { name: "Make a plan" }).click();
  await expect(page.getByText(/\d+ units? · \d+ lessons?/)).toBeVisible();
  await page.getByRole("button", { name: "Create course" }).click();

  // The preview's speaker is the chosen guide, not plain narration.
  const narration = page.locator(".preview-slide-narration");
  await expect(narration.getByText("Biscuit", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  await expect(narration).toContainText("Hi, Biscuit here.");
});
