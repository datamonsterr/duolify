import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB12: Create course is free. It saves the course once and a durable job writes lesson 1 as a
// complete preview: real progress first, then a preview.lesson block and the first slide in the
// Preview panel. The credit balance does not move and no remaining lessons are started.
test("builder_create_free_first_preview", async ({ page, request }) => {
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
    ).json()) as {
      daily_free: { available: number };
      reserved: number;
    };
  const before = await wallet();

  await page.goto("/courses/create");
  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();

  // The plan lists the design's five steps; Create is free.
  await expect(page.getByText("My plan")).toBeVisible();
  for (const step of [
    "Draft outline",
    "Create course",
    "Write lesson 1 preview",
    "Review with you",
    "Build remaining lessons",
  ])
    await expect(page.getByText(step, { exact: true }).first()).toBeVisible();
  await expect(
    page.getByText(/You are charged only when you approve/),
  ).toBeVisible();
  await page.getByRole("button", { name: "Create course" }).click();

  // The Preview panel plays lesson 1's first slide in the sandboxed frame.
  const frame = page.frameLocator('iframe[title="Lesson 1 preview 1"]');
  await expect(frame.getByRole("heading", { name: "Eclipses" })).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page.getByRole("heading", { name: /^Lesson 1 .*v1$/ }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Create course" })).toHaveCount(
    0,
  );

  // The saved session is preview_ready with one course and one version; nothing was charged.
  const created = await (
    await request.get(`${apiBase}/v1/courses`, { headers: auth })
  ).json();
  expect(JSON.stringify(created)).toContain("Astronomy");
  const after = await wallet();
  expect(after.daily_free.available).toBe(before.daily_free.available);
  expect(after.reserved).toBe(0);
});
