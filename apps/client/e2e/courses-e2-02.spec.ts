import { test, expect } from "./accounts-fixture";
test.beforeEach(({ page }) =>
  // The old brief form stays one release for rollback; these tests cover it.
  page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_brief", "off"),
  ),
);

for (const width of [1280, 390, 360]) {
  test(`create confirmed edited outline and reload at ${width}px`, async ({
    page,
  }) => {
    const mobile = width < 768;
    await page.setViewportSize({ width, height: mobile ? 844 : 900 });
    await page.emulateMedia({
      colorScheme: mobile ? "dark" : "light",
      reducedMotion: "reduce",
    });
    let creates = 0;
    let draft = {
      id: "draft",
      brief_revision: "brief",
      revision: 2,
      outline: [
        {
          id: "u2",
          title: "Applied chat title",
          lessons: [{ id: "l2", title: "Planets", goal: "Observe planets" }],
        },
        {
          id: "u1",
          title: "Moon",
          lessons: [{ id: "l1", title: "Phases", goal: "Explain phases" }],
        },
      ],
      history: [],
      confirmed: null,
    };
    // This spec covers outline creation only; keep the lesson test surface out of it.
    await page.route("**/v1/features", (r) =>
      r.fulfill({ json: { lesson_test_tracer_enabled: false } }),
    );
    await page.route("**/v1/course-brief/config", (r) =>
      r.fulfill({
        json: { enabled: true, credits: 0, pricing_version: "fixture" },
      }),
    );
    await page.route("**/v1/course-brief/confirm", (r) =>
      r.fulfill({ json: { id: "brief", brief: { topic: "Sky" } } }),
    );
    await page.route("**/v1/outline-drafts?*", (r) =>
      r.fulfill({ json: { draft } }),
    );
    await page.route("**/v1/outline-drafts/draft", (r) => {
      if (r.request().method() === "PUT")
        draft = {
          ...draft,
          ...r.request().postDataJSON(),
          revision: draft.revision + 1,
        };
      return r.fulfill({ json: draft });
    });
    await page.route("**/v1/outline-drafts/draft/confirm", (r) =>
      r.fulfill({
        json: {
          draft_id: draft.id,
          revision: draft.revision,
          content_hash: "hash",
          outline: draft.outline,
        },
      }),
    );
    await page.route("**/v1/me/credits", (r) =>
      r.fulfill({ json: { purchased: 400, subscription: 0 } }),
    );
    await page.route("**/v1/course-creations/quote", (r) =>
      r.fulfill({
        json: {
          id: "10000000-0000-4000-8000-000000000055",
          effective_from: "2026-11-20T00:00:00Z",
          content_ceiling: 55,
          audio_ceiling: 0,
          pricing_version: "fixture",
          expires_at: new Date(Date.now() + 300000).toISOString(),
        },
      }),
    );
    await page.route(
      "**/v1/quotes/10000000-0000-4000-8000-000000000055/accept",
      (r) => r.fulfill({ json: { accepted: true } }),
    );
    await page.route("**/v1/course-creations", (r) => {
      creates++;
      expect(r.request().postDataJSON()).toEqual({
        draft_id: "draft",
        expected_revision: draft.revision,
        quote_id: "10000000-0000-4000-8000-000000000055",
      });
      return r.fulfill({
        json: {
          id: "creation",
          state: "enrolled",
          course_id: "c2222222-2222-4222-8222-222222222222",
        },
      });
    });
    await page.route(
      "**/v1/courses/c2222222-2222-4222-8222-222222222222",
      (r) =>
        r.fulfill({
          json: {
            id: "c2222222-2222-4222-8222-222222222222",
            title: "Sky",
            description: "",
            units: draft.outline.map((u, i) => ({
              ...u,
              lessons: u.lessons.map((l) => ({
                ...l,
                state: i === 0 ? "ready_to_generate" : "locked",
              })),
            })),
          },
        }),
    );
    await page.goto("/courses/create");
    await page.getByRole("link", { name: "Prefer a form?" }).click();
    await page.getByLabel("Topic", { exact: true }).fill("Sky");
    await page
      .getByRole("button", { name: "Confirm brief", exact: true })
      .click();
    await page.getByRole("button", { name: "Resume saved outline" }).click();
    await page
      .getByLabel("Title for Moon", { exact: true })
      .fill("My edited Moon");
    await page
      .getByRole("button", { name: "Confirm outline", exact: true })
      .click();
    expect(creates).toBe(0);
    await page.getByRole("button", { name: "Review creation cost" }).click();
    const cost = page.getByRole("region", {
      name: "Creation cost",
      exact: true,
    });
    await expect(cost.getByText(/Up to 55 credits/)).toBeVisible();
    await expect(cost.getByText(/unused credits return/i)).toBeVisible();
    await expect(
      page.locator(".course-create .duo-button.primary"),
    ).toHaveCount(1);
    const disclosure = cost.locator("details");
    const summary = disclosure.locator("summary");
    await expect(summary).toHaveText("Pricing details");
    await expect(disclosure).toHaveJSProperty("open", false);
    await expect(disclosure.getByText(/fixture/)).toBeAttached();
    await expect(disclosure.getByText(/fixture/)).toBeHidden();
    await summary.click();
    await expect(disclosure.getByText(/fixture/)).toBeVisible();
    await expect(disclosure.locator("time")).toHaveAttribute(
      "datetime",
      "2026-11-20T00:00:00Z",
    );
    const credits = page.getByRole("link", {
      name: "Get credits — your edits are kept",
    });
    const back = page.getByRole("button", { name: "Back to outline" });
    await expect(credits).toBeVisible();
    await expect(back).toBeVisible();
    const creditBox = (await credits.boundingBox())!;
    const backBox = (await back.boundingBox())!;
    for (const box of [creditBox, backBox, (await summary.boundingBox())!]) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    expect(
      Math.max(
        backBox.y - (creditBox.y + creditBox.height),
        backBox.x - (creditBox.x + creditBox.width),
      ),
    ).toBeGreaterThanOrEqual(8);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await summary.click();
    expect(creates).toBe(0);
    await page.getByRole("button", { name: /Create outline.*55/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(
      /course\/c2222222-2222-4222-8222-222222222222/,
    );
    await expect(
      page.getByRole("heading", { name: "My edited Moon" }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Applied chat title" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Ready to generate.*Planets/ }),
    ).toBeDisabled();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "My edited Moon" }),
    ).toBeVisible();
    expect(creates).toBe(1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
}
