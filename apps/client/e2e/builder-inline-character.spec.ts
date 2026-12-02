import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB09: create a guide Character inline in the builder thread (the free guided creation chat),
// which selects it; cancel keeps the brief; Make a plan carries the owned id through the real API,
// which pins its version. Builder and Character calls go to the real API; the Engine is the mock.
test("builder_inline_character_create", async ({ page, request }) => {
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_builder", "on"),
  );
  const saved: Record<string, unknown>[] = [];
  await page.route(/\/v1\/(builder-sessions|characters)/, async (route) => {
    const original = route.request();
    const target = new URL(original.url());
    target.host = new URL(apiBase).host;
    const headers = original.headers();
    delete headers.origin;
    if (original.method() === "PUT" && original.url().includes("builder"))
      saved.push(
        (original.postDataJSON() as { answers: Record<string, unknown> })
          .answers,
      );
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

  // No character is the visible default until the Learner picks a guide.
  const none = page.getByRole("button", { name: /No character/ });
  await expect(none).toHaveAttribute("aria-pressed", "true");

  // Cancel keeps the brief: the inline creator closes and the earlier answer stays.
  await page.getByRole("button", { name: /Create one/ }).click();
  await expect(
    page.getByRole("region", { name: "Create a character" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Create a character" }),
  ).toHaveCount(0);
  await expect(page).toHaveURL(/\/courses\/create/);
  await expect(none).toHaveAttribute("aria-pressed", "true");

  // Create one inline; saving selects the new Character without leaving the builder.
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
  await expect(none).toHaveAttribute("aria-pressed", "false");
  await expect(page).toHaveURL(/\/courses\/create/);

  // The plan request carries the saved Character id; the API pinned its version.
  await page.getByRole("button", { name: "Make a plan" }).click();
  await expect(page.getByText(/\d+ units? · \d+ lessons?/)).toBeVisible();
  const owned = saved.find((a) => typeof a.character_id === "string");
  expect(owned?.character_id).toMatch(/^[0-9a-f-]{36}$/);
  const id = await page.evaluate(() =>
    sessionStorage.getItem(
      Object.keys(sessionStorage).find((k) =>
        k.startsWith("duolify.builder-session-id:"),
      )!,
    ),
  );
  const token = await page.evaluate(
    () =>
      JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!)
        .access_token as string,
  );
  const head = await (
    await request.get(`${apiBase}/v1/builder-sessions/${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
  ).json();
  expect(head.answers.character_id).toBe(owned?.character_id);
  expect(head.answers.character_version).toBe(1);
  expect(head.state).toBe("plan_ready");
});
