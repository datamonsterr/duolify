import { test, expect } from "./accounts-fixture";

for (const mobile of [false, true]) {
  test(`Lesson 3 test shows a review question from Lesson 1 and a wrong answer does not block the pass ${mobile ? "mobile" : "desktop"}`, async ({
    page,
  }) => {
    await page.setViewportSize(
      mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    );
    await page.emulateMedia({ reducedMotion: "reduce" });

    const courseId = "c5555555-5555-4555-8555-555555555555";
    const lessonId = "l5555555-5555-4555-8555-555555555555";
    const course = {
      id: courseId,
      title: "Night Sky",
      description: "Learn the sky.",
      units: [
        {
          id: "u1",
          title: "Look up",
          lessons: [
            {
              id: lessonId,
              title: "Planets",
              goal: "Planets",
              state: "current",
            },
          ],
        },
      ],
    };
    const review = {
      question_id: "r1",
      topic_id: "top-stars",
      kind: "review",
      prompt: "What shines by its own light?",
      choices: ["Stars", "Moons"],
    };
    const own = {
      question_id: "q1",
      topic_id: "top-planets",
      prompt: "What do planets orbit?",
      choices: ["A star", "A moon"],
    };

    await page.route("**/v1/features", (r) =>
      r.fulfill({ json: { lesson_test_tracer_enabled: true } }),
    );
    await page.route("**/v1/courses", (r) =>
      r.request().method() === "GET"
        ? r.fulfill({
            json: { courses: [course], active_course_id: courseId },
          })
        : r.continue(),
    );
    await page.route(`**/v1/courses/${courseId}`, (r) =>
      r.fulfill({ json: course }),
    );
    await page.route(`**/v1/lessons/${lessonId}`, (r) =>
      r.fulfill({
        json: {
          id: lessonId,
          course_id: courseId,
          title: "Planets",
          slides: [],
        },
      }),
    );
    await page.route(`**/v1/lessons/${lessonId}/test`, (r) =>
      r.fulfill({
        json: {
          session_id: "sess-5",
          lesson_id: lessonId,
          course_id: courseId,
          questions: [review, own],
          resolved_topics: 0,
          total_topics: 1,
        },
      }),
    );
    await page.route(`**/v1/lessons/${lessonId}/test/answer`, (r) => {
      const body = r.request().postDataJSON();
      if (body.question_id === "r1") {
        return r.fulfill({
          json: {
            correct: false,
            kind: "review",
            passed: false,
            answer_index: 0,
            explanation: "Stars make their own light.",
            resolved_topics: 0,
            total_topics: 1,
            retry_queue_count: 0,
          },
        });
      }
      return r.fulfill({
        json: {
          correct: true,
          passed: true,
          answer_index: 0,
          explanation: "Planets orbit a star.",
          resolved_topics: 1,
          total_topics: 1,
          retry_queue_count: 0,
        },
      });
    });

    await page.goto(`/lesson/${lessonId}/test`);

    await expect(page.getByText("What shines by its own light?")).toBeVisible();
    await expect(page.getByText("Review", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("progressbar", { name: "Test progress" }),
    ).toHaveAttribute("aria-valuenow", "0");

    await page.getByLabel("Moons").check();
    await page.getByRole("button", { name: /Check/i }).click();
    await expect(page.getByText(/Not quite — here's why/i)).toBeVisible();
    await expect(page.getByText("Stars make their own light.")).toBeVisible();
    await expect(
      page.getByRole("progressbar", { name: "Test progress" }),
    ).toHaveAttribute("aria-valuenow", "0");
    await page.getByRole("button", { name: /Continue/i }).click();

    await expect(page.getByText("What do planets orbit?")).toBeVisible();
    await expect(page.getByText("Review", { exact: true })).toHaveCount(0);
    await page.getByLabel("A star").check();
    await page.getByRole("button", { name: /Check/i }).click();
    await page.getByRole("button", { name: /Continue/i }).click();
    await expect(page.getByText(/One idea clearer/i)).toBeVisible();
  });
}
