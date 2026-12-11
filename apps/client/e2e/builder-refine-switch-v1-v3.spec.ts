import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB14: refine lesson 1 with chips and text, then move between any versions. Create the free
// first preview, revise twice from the Preview and refine step, switch v1 and v3, and reload:
// the selected version and its manifest stay. Nothing is charged at any point.
test("builder_refine_switch_v1_v3", async ({ page, request }) => {
  test.setTimeout(150_000);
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
  await page.goto("/courses");
  const tokens = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem("duolify.native-store-fixture") ?? "null",
    ),
  );
  const auth = { Authorization: `Bearer ${tokens.access_token}` };
  const wallet = async () =>
    (await (
      await request.get(`${apiBase}/v1/credits/wallet`, { headers: auth })
    ).json()) as { daily_free: { available: number }; reserved: number };
  const before = await wallet();

  await page.goto("/courses/create");
  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await page.getByRole("button", { name: "Create course" }).click();

  const heading = (n: number) =>
    page.getByRole("heading", { name: new RegExp(`^Lesson 1 .*v${n}$`) });
  await expect(heading(1)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Lesson 1 is ready (version 1)")).toBeVisible();
  // One version: no switch yet. Update needs a chip or text first, and costs nothing.
  await expect(page.getByRole("group", { name: "Version" })).toHaveCount(0);
  const update = page.getByRole("button", { name: "Update lesson" });
  await expect(update).toBeDisabled();
  await expect(page.getByText(/about \d+ credits/)).toHaveCount(0);

  // Revision 1: two chips.
  await page.getByRole("button", { name: "Shorter", exact: true }).click();
  await page.getByRole("button", { name: "More examples" }).click();
  await expect(update).toBeEnabled();
  await update.click();
  await expect(heading(2)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText("Lesson 1 is ready (version 2)")).toBeVisible();
  await expect(page.getByText("Shorter").first()).toBeVisible();

  // Revision 2: chip and free text from the composer.
  await page.getByRole("button", { name: "Simpler words" }).click();
  await page.getByLabel("Message").fill("Keep it friendly.");
  await page.getByRole("button", { name: "Update lesson" }).click();
  await expect(heading(3)).toBeVisible({ timeout: 60_000 });

  const group = page.getByRole("group", { name: "Version" });
  const pressed = (name: string) =>
    group.getByRole("button", { name, exact: true });
  await expect(pressed("v3")).toHaveAttribute("aria-pressed", "true");

  // Back to v1: its own manifest plays; the head stays v3.
  await pressed("v1").click();
  await expect(heading(1)).toBeVisible();
  await expect(pressed("v1")).toHaveAttribute("aria-pressed", "true");
  await expect(
    page
      .frameLocator('iframe[title="Lesson 1 preview 1"]')
      .getByRole("heading", { name: "Eclipses" }),
  ).toBeVisible();
  // While v1 is selected, Update is held back: a revision refines the latest version.
  await expect(
    page.getByRole("button", { name: "Update lesson" }),
  ).toBeDisabled();

  // Reload keeps the selection, then v3 is one click away.
  await page.reload();
  await expect(heading(1)).toBeVisible({ timeout: 30_000 });
  await expect(pressed("v1")).toHaveAttribute("aria-pressed", "true");
  await pressed("v3").click();
  await expect(heading(3)).toBeVisible();
  await expect(pressed("v3")).toHaveAttribute("aria-pressed", "true");

  // Approve is routed (CB15/CB16) and offered for the selected version; nothing was charged along
  // the way and pressing it is the only thing that can charge.
  await expect(
    page.getByRole("button", { name: "Approve · build the rest" }),
  ).toBeEnabled();
  const after = await wallet();
  expect(after.daily_free.available).toBe(before.daily_free.available);
  expect(after.reserved).toBe(0);
});
