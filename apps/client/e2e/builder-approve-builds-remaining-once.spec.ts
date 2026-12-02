import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

type Block = {
  type: string;
  payload: Record<string, unknown>;
  actions: { action_id: string; kind: string; target_ids: string[] }[];
};
type Session = {
  session_id: string;
  revision: number;
  state: string;
  plan_id: string | null;
  plan_revision: number;
  course_id: string | null;
  job_id: string | null;
  head_preview_version_id: string | null;
  selected_preview_version_id: string | null;
  turns: { blocks: Block[] }[];
};
type Course = {
  units: { lessons: { id: string; state: string; content: string }[] }[];
};
type Wallet = { purchased: number; reserved: number };

// CB16: Approve builds the remaining lessons once. Fund, create and approve version 1; the build
// finishes with every planned lesson present, Lesson 1 is the selected version, exactly one
// settlement is taken, and nothing is unlocked or completed by building.
test("builder_approve_builds_remaining_once", async ({ page }) => {
  test.setTimeout(150_000);
  await page.goto("/courses");
  const tokens = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem("duolify.native-store-fixture") ?? "null",
    ),
  );
  const call = async (
    method: string,
    path: string,
    body?: unknown,
    revision?: number,
  ) => {
    const response = await page.context().request.fetch(apiBase + path, {
      method,
      headers: {
        Authorization: `Bearer ${tokens.access_token}`,
        "Idempotency-Key": crypto.randomUUID(),
        ...(revision ? { "If-Match": `"${revision}"` } : {}),
      },
      data: body,
    });
    const text = await response.text();
    return {
      status: response.status(),
      body: text ? (JSON.parse(text) as unknown) : null,
    };
  };
  const wallet = async () =>
    (await call("GET", "/v1/credits/wallet")).body as Wallet;
  const pricing = (await call("GET", "/v1/pricing")).body as {
    actions: Record<string, { credits: number }>;
  };
  const price = pricing.actions.outline.credits;

  const brief = {
    topic: "Astronomy",
    goal: "Read the night sky",
    include_topics: "Planets, Moon phases, Stars",
    skip_topics: "Astrology",
    level: "beginner",
    maths: "light",
    viewing_conditions: "balcony",
    lesson_length: "5",
    language: "English",
    duration: "1m",
    days_per_week: 4,
    character_id: null,
    lesson_styles: ["stories"],
  };
  const created = await call("POST", "/v1/builder-sessions", {});
  const id = (created.body as Session).session_id;
  const saved = await call(
    "PUT",
    `/v1/builder-sessions/${id}`,
    { answers: brief },
    (created.body as Session).revision,
  );
  const confirmed = await call(
    "POST",
    `/v1/builder-sessions/${id}/confirm-details`,
    {},
    (saved.body as Session).revision,
  );
  const plan = (
    await call(
      "POST",
      `/v1/builder-sessions/${id}/plan`,
      {},
      (confirmed.body as Session).revision,
    )
  ).body as Session;
  const planBlock = plan.turns.at(-1)!.blocks.find((b) => b.type === "plan")!;
  const lessonCount = planBlock.payload.lesson_count as number;
  expect(lessonCount).toBeGreaterThan(2);
  const createAction = plan.turns
    .at(-1)!
    .blocks.flatMap((b) => b.actions)
    .find((a) => a.kind === "create_course")!;
  expect(
    (
      await call(
        "POST",
        `/v1/builder-sessions/${id}/create`,
        {
          action_id: createAction.action_id,
          plan_id: plan.plan_id,
          plan_revision: plan.plan_revision,
        },
        plan.revision,
      )
    ).status,
  ).toBe(200);

  const until = async (check: (s: Session) => boolean, label: string) => {
    let latest: Session | undefined;
    await expect
      .poll(
        async () => {
          latest = (await call("GET", `/v1/builder-sessions/${id}`))
            .body as Session;
          return check(latest);
        },
        { message: label, timeout: 60_000 },
      )
      .toBe(true);
    return latest!;
  };
  const ready = await until(
    (s) => s.state === "preview_ready" && s.head_preview_version_id !== null,
    "v1 ready",
  );
  const v1 = ready.head_preview_version_id!;
  const preview = (
    await call("GET", `/v1/builder-sessions/${id}/previews/${v1}`)
  ).body as { slides: { html: string }[] };

  // No build exists before Approve: the course holds no lesson content yet.
  const courseId = ready.course_id!;
  const before = (await call("GET", `/v1/courses/${courseId}`)).body as Course;
  expect(
    before.units.flatMap((u) => u.lessons).every((l) => l.content !== "ready"),
  ).toBe(true);

  expect(
    (await call("POST", "/test/builder/fund", { credits: price * 3 })).status,
  ).toBe(204);
  const funded = await wallet();
  const approved = await call(
    "POST",
    `/v1/builder-sessions/${id}/approve`,
    {
      action_id: "action-approve-build",
      plan_id: ready.plan_id,
      version_id: v1,
    },
    ready.revision,
  );
  expect(approved.status).toBe(200);
  expect((approved.body as Session).state).toBe("building");

  const built = await until((s) => s.state === "built", "build completes");
  const receipt = built.turns.at(-1)!.blocks[0];
  expect(receipt.type).toBe("progress.live");
  expect(receipt.payload.completed_count).toBe(lessonCount - 1);
  expect(receipt.payload.total_count).toBe(lessonCount - 1);

  // Every planned lesson exists with content; only Lesson 1 is open.
  const course = (await call("GET", `/v1/courses/${courseId}`)).body as Course;
  const lessons = course.units.flatMap((u) => u.lessons);
  expect(lessons).toHaveLength(lessonCount);
  expect(lessons.every((l) => l.content === "ready")).toBe(true);
  expect(lessons[0].state).toBe("current");
  expect(lessons.slice(1).every((l) => l.state === "locked")).toBe(true);

  // Lesson 1 is the selected version, copied.
  const first = (await call("GET", `/v1/lessons/${lessons[0].id}`)).body as {
    slides: { html: string }[];
  };
  expect(first.slides.map((s) => s.html)).toEqual(
    preview.slides.map((s) => s.html),
  );
  // A prebuilt lesson stays closed until the one before it is passed.
  expect((await call("GET", `/v1/lessons/${lessons[1].id}`)).status).toBe(404);

  // Exactly one settlement: the hold is gone, credits were taken once, and nothing more follows.
  const settled = await wallet();
  expect(settled.reserved).toBe(0);
  expect(settled.purchased).toBeLessThan(funded.purchased);
  expect(settled.purchased).toBeGreaterThanOrEqual(funded.purchased - price);
  await page.waitForTimeout(3_000);
  expect(await wallet()).toMatchObject({
    purchased: settled.purchased,
    reserved: 0,
  });
});

// CB16 client: the Approve button. Without funds it shows the insufficient-credits error with a
// link to the credits route and the session stays refinable; once funded, the same button builds the
// remaining lessons, progress reads "Building lessons N of M" and the "Remaining lessons"
// checkpoint completes.
test("builder_approve_button_builds_and_shows_credits_link", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_builder", "on"),
  );
  await page.route(
    /\/v1\/(builder-sessions|pricing|courses\/[^/?]+)([/?]|$)/,
    async (route) => {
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
    },
  );
  await page.goto("/courses");
  const tokens = await page.evaluate(() =>
    JSON.parse(
      sessionStorage.getItem("duolify.native-store-fixture") ?? "null",
    ),
  );
  const auth = { Authorization: `Bearer ${tokens.access_token}` };

  await page.goto("/courses/create");
  const header = page.locator(".builder-header");
  await expect(header.getByText("Preview free")).toBeVisible();
  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await page.getByRole("button", { name: "Create course" }).click();
  await expect(
    page.getByRole("heading", { name: /^Lesson 1 .*v1$/ }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(header.getByText(/^Approve: \d+ credits?$/)).toBeVisible();

  const approve = page.getByRole("button", {
    name: "Approve · build the rest",
  });
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(
    page.getByText("You need more credits to approve."),
  ).toBeVisible();
  await expect(page.getByRole("link", { name: "Add credits" })).toHaveAttribute(
    "href",
    "/credits",
  );

  // Fund the learner, then approve again from the same refine card.
  const price = (
    (await (
      await request.get(`${apiBase}/v1/pricing`, { headers: auth })
    ).json()) as {
      actions: Record<string, { credits: number }>;
    }
  ).actions.outline.credits;
  expect(
    (
      await request.post(`${apiBase}/test/builder/fund`, {
        headers: auth,
        data: { credits: price * 3 },
      })
    ).status(),
  ).toBe(204);
  await expect(approve).toBeEnabled();
  await approve.click();
  await expect(page.getByText("All lessons are built")).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText("5 of 5 done")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Checkpoints 10/10" }),
  ).toBeVisible();
  await expect(header.locator(".builder-credits")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await expect(
    page.locator("li.cp-row.done", { hasText: "Remaining lessons" }).first(),
  ).toBeAttached();
  const start = page.getByRole("link", { name: "Start lesson 1" });
  await expect(start).toHaveClass(/\bprimary\b/);
  const href = await start.getAttribute("href");
  expect(href).toMatch(/^\/lesson\/[^?]+\?returnTo=%2Fcourse%2F/);
  await start.click();
  await expect(page).toHaveURL(new URL(href!, page.url()).toString());
});
