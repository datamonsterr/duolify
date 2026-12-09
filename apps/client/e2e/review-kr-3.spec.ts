import { expect, test } from "./accounts-fixture";

const courseA = "c4460000-0000-4000-8000-000000000001";
const courseB = "c4460000-0000-4000-8000-000000000002";
const lessonA = "a4460000-0000-4000-8000-000000000001";
const lessonB = "a4460000-0000-4000-8000-000000000002";

const reviewQ1 = "d4460000-0000-4000-8000-000000000001";
const reviewQ2 = "d4460000-0000-4000-8000-000000000002";
const reviewCorrectChoice = "Sunlight hits half the Moon";

test.beforeEach(async ({ page }) => {
  await page.route("**/v1/features", (route) =>
    route.fulfill({
      json: {
        lesson_test_tracer_enabled: true,
        retention_review: true,
        confidence_tap: true,
      },
    }),
  );
});

test("Home hides Review when nothing is due, and lesson pass + Sure miss highlight Surprise", async ({
  page,
}) => {
  await page.route("**/v1/courses", (route) =>
    route.fulfill({
      json: {
        courses: [
          {
            id: courseA,
            title: "Everyday astronomy",
            description: "Find your way around the night sky.",
            units: [
              {
                title: "Unit 1",
                lessons: [
                  { id: lessonA, title: "Moon phases", state: "current" },
                ],
              },
            ],
          },
        ],
        active_course_id: courseA,
      },
    }),
  );
  await page.route(`**/v1/courses/${courseA}`, (route) =>
    route.fulfill({
      json: {
        id: courseA,
        title: "Everyday astronomy",
        description: "Find your way around the night sky.",
        units: [
          {
            title: "Unit 1",
            lessons: [{ id: lessonA, title: "Moon phases", state: "current" }],
          },
        ],
      },
    }),
  );
  await page.route("**/v1/review/due", (route) =>
    route.fulfill({ json: { due_count: 0 } }),
  );

  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Everyday astronomy" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Review", exact: true }),
  ).toHaveCount(0);

  await page.route(`**/v1/lessons/${lessonA}/manifest`, (route) =>
    route.fulfill({ json: {} }),
  );
  await page.route(`**/v1/lessons/${lessonA}/test`, (route) =>
    route.fulfill({
      json: {
        course_id: courseA,
        questions: [
          {
            question_id: "q-base",
            topic_id: "moon-phases",
            prompt: "What causes Moon phases?",
            choices: ["Earth shadow", reviewCorrectChoice],
          },
        ],
        resolved_topics: 0,
        total_topics: 1,
      },
    }),
  );

  const submittedConfidences: string[] = [];
  await page.route(`**/v1/lessons/${lessonA}/test/answer`, async (route) => {
    const body = route.request().postDataJSON() as {
      question_id: string;
      choice_index: number;
      confidence?: string;
    };
    submittedConfidences.push(body.confidence ?? "none");
    if (body.question_id === "q-base") {
      return route.fulfill({
        json: {
          correct: false,
          passed: false,
          answer_index: 1,
          explanation: "Phases come from the Sun-Moon-Earth angle.",
          resolved_topics: 0,
          total_topics: 1,
          retry_queue_count: 1,
          retry_variant: {
            question_id: "q-retry",
            topic_id: "moon-phases",
            variant_of: "q-base",
            is_variant: true,
            prompt: "Why does the Moon appear crescent some nights?",
            choices: [reviewCorrectChoice, "Clouds block half"],
          },
        },
      });
    }
    return route.fulfill({
      json: {
        correct: true,
        passed: true,
        answer_index: 0,
        explanation: "We see the lit half from changing angles.",
        resolved_topics: 1,
        total_topics: 1,
        retry_queue_count: 0,
      },
    });
  });

  await page.goto(`/lesson/${lessonA}/test`);
  await page.getByRole("button", { name: "Sure" }).click();
  await page.getByRole("radio", { name: "Earth shadow" }).check();
  await page.getByRole("button", { name: "Check" }).click();

  await expect(page.getByText("Surprise")).toBeVisible();
  await expect(
    page.getByText("Phases come from the Sun-Moon-Earth angle."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  await page.getByRole("button", { name: "Think so" }).click();
  await page.getByRole("radio", { name: reviewCorrectChoice }).check();
  await page.getByRole("button", { name: "Check" }).click();
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(
    page.getByRole("heading", { name: "One idea clearer.", level: 1 }),
  ).toBeVisible();
  expect(submittedConfidences).toEqual(["sure", "think_so"]);
});

test("Review next day mixes Courses, guards tutor hints, handles Sure miss, and updates Streak", async ({
  page,
}) => {
  await page.route("**/v1/courses", (route) =>
    route.fulfill({
      json: {
        courses: [
          {
            id: courseA,
            title: "Everyday astronomy",
            description: "Sky",
            units: [
              {
                title: "U1",
                lessons: [{ id: lessonA, title: "Moon", state: "done" }],
              },
            ],
          },
        ],
        active_course_id: courseA,
      },
    }),
  );
  await page.route(`**/v1/courses/${courseA}`, (route) =>
    route.fulfill({
      json: {
        id: courseA,
        title: "Everyday astronomy",
        description: "Sky",
        units: [
          {
            title: "U1",
            lessons: [{ id: lessonA, title: "Moon", state: "done" }],
          },
        ],
      },
    }),
  );

  let dueCount = 2;
  await page.route("**/v1/review/due", (route) =>
    route.fulfill({ json: { due_count: dueCount } }),
  );

  await page.route("**/v1/review/sessions", (route) =>
    route.fulfill({
      json: {
        session_id: "rev-sess-1",
        due_count: 2,
        total: 2,
        answered: 0,
        correct: 0,
        completed: false,
        questions: [
          {
            question_id: reviewQ1,
            course_id: courseA,
            course_title: "Everyday astronomy",
            lesson_id: lessonA,
            lesson_title: "Moon",
            topic_id: "moon-phases",
            prompt: "Which statement explains Moon phases?",
            choices: [reviewCorrectChoice, "Earth casts a shadow nightly"],
          },
          {
            question_id: reviewQ2,
            course_id: courseB,
            course_title: "Plant science",
            lesson_id: lessonB,
            lesson_title: "Roots",
            topic_id: "osmosis",
            prompt: "How do root hairs absorb water?",
            choices: ["By osmosis", "By photosynthesis"],
          },
        ],
      },
    }),
  );

  await page.route(`**/v1/courses/${courseA}/tutor/thread`, (route) =>
    route.fulfill({ json: { thread: null, messages: [] } }),
  );
  await page.route(`**/v1/courses/${courseA}/tutor/personas*`, (route) =>
    route.fulfill({ json: { cast_source: "default", tutors: [] } }),
  );
  await page.route(`**/v1/courses/${courseA}/tutor/quote`, (route) => {
    expect(route.request().postDataJSON().lesson).toEqual({
      lesson_id: lessonA,
      slide_index: 0,
      question_id: reviewQ1,
    });
    return route.fulfill({
      json: {
        id: "rev-hint-quote",
        content_ceiling: 5,
        pricing_version: "test",
        daily_free_eligible: true,
        expires_at: new Date(Date.now() + 600000).toISOString(),
      },
    });
  });
  await page.route("**/v1/quotes/rev-hint-quote/accept", (route) =>
    route.fulfill({ json: { accepted: true } }),
  );
  await page.route(`**/v1/courses/${courseA}/tutor/messages`, (route) =>
    route.fulfill({
      contentType: "text/event-stream",
      body:
        [
          'event: thread\ndata: {"thread_id":"t-rev"}',
          'event: delta\ndata: {"text":"Think about how much of the Moon faces the Sun."}',
          'event: done\ndata: {"message_id":"m-rev","thread_id":"t-rev","replayed":false}',
        ].join("\n\n") + "\n\n",
    }),
  );

  const answers: Array<{ question_id: string; confidence: string }> = [];
  await page.route("**/v1/review/sessions/rev-sess-1/answer", async (route) => {
    const body = route.request().postDataJSON() as {
      question_id: string;
      choice_index: number;
      confidence?: string;
    };
    answers.push({
      question_id: body.question_id,
      confidence: body.confidence ?? "none",
    });
    if (body.question_id === reviewQ1) {
      return route.fulfill({
        json: {
          correct: false,
          answer_index: 0,
          explanation: "Sunlight lights half the Moon; our angle changes.",
          answered: 1,
          correct_count: 0,
          total: 2,
          completed: false,
          streak_counted: false,
          due_next_day: true,
        },
      });
    }
    dueCount = 0;
    return route.fulfill({
      json: {
        correct: true,
        answer_index: 0,
        explanation: "Water enters root hairs by osmosis.",
        answered: 2,
        correct_count: 1,
        total: 2,
        completed: true,
        streak_counted: true,
      },
    });
  });

  let streakDone = false;
  await page.route("**/v1/gamification", (route) =>
    route.fulfill({
      json: {
        total_xp: 10,
        daily_xp: 0,
        daily_goal: 20,
        goal_options: [10, 20],
        goal_met: false,
        local_date: "2026-12-08",
        time_zone: "UTC",
      },
    }),
  );
  await page.route("**/v1/gamification/streak**", (route) =>
    route.fulfill({
      json: {
        current_days: streakDone ? 2 : 1,
        longest_days: 2,
        today_done: streakDone,
        local_date: "2026-12-08",
        time_zone: "UTC",
        as_of: "2026-12-08T10:00:00Z",
        rollover_pending: false,
        month: "2026-12",
        calendar: [],
        freezes: { held: 0, cap: 2, milestone_days: 7, next_milestone_in: 6 },
        last_earned: null,
        notices: [],
      },
    }),
  );

  await page.goto("/");
  const reviewLink = page.getByRole("link", { name: "Review", exact: true });
  await expect(reviewLink).toBeVisible();
  await expect(page.getByText("2 topics due")).toBeVisible();
  await reviewLink.click();

  await expect(page.getByText("Everyday astronomy · Moon")).toBeVisible();
  await expect(page.getByRole("main")).toHaveCount(1);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => {
      document.documentElement.lang = "ar";
      document.documentElement.dir = "rtl";
    });
    const overflow = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      inner: window.innerWidth,
    }));
    expect(overflow.scroll).toBeLessThanOrEqual(overflow.inner);
  }
  await page.evaluate(() => {
    document.documentElement.lang = "en";
    document.documentElement.dir = "ltr";
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole("button", { name: "Need a hint?" }).click();
  const message = page.getByRole("textbox", { name: "Message" });
  await message.fill("Hint please?");
  await message.press("Enter");
  await expect(page.getByRole("log")).toContainText(
    "Think about how much of the Moon faces the Sun.",
  );

  // Sure + wrong shows highlighted Surprise correction
  await page.getByRole("button", { name: "Sure" }).click();
  await page
    .getByRole("radio", { name: "Earth casts a shadow nightly" })
    .check();
  await page.getByRole("button", { name: "Check" }).click();
  await expect(page.getByText("Surprise")).toBeVisible();
  await expect(
    page.getByText("Sunlight lights half the Moon; our angle changes."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();

  // Second question is from the second Course
  await expect(page.getByText("Plant science · Roots")).toBeVisible();
  await page.getByRole("button", { name: "Guess" }).click();
  await page.getByRole("radio", { name: "By osmosis" }).check();
  await page.getByRole("button", { name: "Check" }).click();
  streakDone = true;
  await page.getByRole("button", { name: "Continue" }).click();

  await expect(page.getByText("Review complete!")).toBeVisible();
  await expect(page.getByText("Streak updated for today")).toBeVisible();
  expect(answers).toEqual([
    { question_id: reviewQ1, confidence: "sure" },
    { question_id: reviewQ2, confidence: "guess" },
  ]);

  await page.goto("/streak");
  await expect(page.getByText("Today is done")).toBeVisible();
});
