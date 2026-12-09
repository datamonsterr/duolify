import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";
import type { Page } from "@playwright/test";
import type { OutlineDraft } from "../src/features/courses/outline";
test.beforeEach(({ page }) =>
  // The old brief form stays one release for rollback; these tests cover it.
  page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_brief", "off"),
  ),
);

const questions = [
  {
    question_id: "prior",
    text: "How much do you already know about variables?",
    options: [
      "I already know variables",
      "Start from zero",
      "I can write simple code",
      "New to programming",
    ],
  },
  {
    question_id: "result",
    text: "What should you be able to do at the end?",
    options: [
      "Read code",
      "Write small programs",
      "Build a project",
      "Explain the ideas",
    ],
  },
];

async function open(
  page: Page,
  request: Parameters<Parameters<typeof test>[2]>[0]["request"],
  withQuestions: boolean,
) {
  const state = { proposals: 0, applied: 0, saved: undefined as unknown };
  await page.route(/\/v1\/(?:course-brief|outline-drafts)/, async (route) => {
    const original = route.request();
    const target = new URL(original.url());
    target.host = new URL(apiBase).host;
    const headers = original.headers();
    delete headers.origin;
    const response = await request.fetch(target.href, {
      method: original.method(),
      headers,
      data: original.postData() ?? undefined,
    });
    if (
      original.method() === "POST" &&
      target.pathname === "/v1/outline-drafts" &&
      response.ok()
    )
      state.saved = (await response.json()) as OutlineDraft;
    await route.fulfill({ response });
  });
  await page.route("**/v1/me/credits", (route) =>
    route.fulfill({ json: { purchased: 400, subscription: 0 } }),
  );
  await page.route("**/v1/quotes", (route) =>
    route.fulfill({
      json: {
        id: "preview-quote",
        content_ceiling: 25,
        pricing_version: "fixture",
        expires_at: new Date(Date.now() + 300000).toISOString(),
      },
    }),
  );
  await page.route("**/v1/quotes/*/accept", (route) =>
    route.fulfill({ json: {} }),
  );
  await page.route("**/v1/course-creations/quote", (route) =>
    route.fulfill({
      json: {
        id: "creation-quote",
        content_ceiling: 55,
        audio_ceiling: 0,
        pricing_version: "fixture",
        expires_at: new Date(Date.now() + 600000).toISOString(),
      },
    }),
  );
  await page.route("**/v1/course-creations", (route) =>
    route.fulfill({
      json: {
        id: "creation-job",
        state: "enrolled",
        course_id: "course-fixture",
      },
    }),
  );
  await page.route("**/v1/courses/preview", (route) =>
    route.fulfill({
      json: {
        sample_outline: {
          title: "Python",
          units: [
            {
              title: "Basics",
              lessons: [
                { title: "Variables", goal: "Name a value" },
                { title: "Loops", goal: "Repeat a step" },
              ],
            },
          ],
        },
        example_slides: [
          {
            slide_id: "sample",
            html: '<div id="root">Python</div>',
            narration: "Start",
            duration_ms: 1000,
          },
        ],
        clarifying_questions: withQuestions ? questions : [],
      },
    }),
  );
  await page.route("**/v1/outline-proposals/quote", (route) =>
    route.fulfill({
      json: {
        id: "proposal-quote",
        content_ceiling: 7,
        pricing_version: "fixture",
        daily_free_eligible: true,
        expires_at: new Date(Date.now() + 600000).toISOString(),
      },
    }),
  );
  await page.route("**/v1/outline-proposals", (route) => {
    state.proposals++;
    const body = route.request().postDataJSON() as { request: string };
    return route.fulfill({
      json: {
        id: "proposal",
        draft_id: "draft",
        base_revision: 1,
        request: body.request,
        state: "delivered",
        decision: "",
        operations: [{ kind: "removed", id: "variables" }],
      },
    });
  });
  await page.route("**/v1/outline-proposals/proposal/apply", (route) => {
    state.applied++;
    const saved = state.saved as OutlineDraft;
    return route.fulfill({
      json: {
        draft: {
          ...saved,
          revision: saved.revision + 1,
          outline: [
            {
              ...saved.outline[0],
              lessons: saved.outline[0].lessons.slice(1),
            },
          ],
        },
        proposal: {
          id: "proposal",
          state: "delivered",
          decision: "applied",
          operations: [],
        },
      },
    });
  });
  await page.goto("/courses/create");
  await page.getByRole("link", { name: "Prefer a form?" }).click();
  await page.getByLabel("Topic", { exact: true }).fill("Python");
  await page
    .getByRole("button", { name: "Confirm brief", exact: true })
    .click();
  await page.getByRole("button", { name: "Review preview cost" }).click();
  await page.getByRole("button", { name: /Confirm & preview/ }).click();
  await page.getByRole("button", { name: "Review sample outline" }).click();
  return state;
}

test("a vague brief gets questions; an answer becomes a quoted proposal the learner applies", async ({
  page,
  request,
}) => {
  const state = await open(page, request, true);
  const chat = page.getByLabel("Outline chat");
  await expect(chat.getByText(questions[0].text)).toBeVisible();
  await expect(chat.getByText(questions[1].text)).toBeVisible();
  for (const question of questions) {
    await expect(
      chat.getByRole("group", { name: question.text }).getByRole("button"),
    ).toHaveCount(question.options.length);
  }
  await expect(
    chat.getByRole("button", { name: "Skip all questions" }),
  ).toBeVisible();
  await chat.getByRole("button", { name: "I already know variables" }).click();
  // The answer goes through the existing cost review and quoted proposal path.
  await expect(page.getByText(/up to 7 credits/i)).toBeVisible();
  // Focus lands on the quote summary, not on the page body.
  await expect(
    page.getByRole("status").filter({ hasText: /up to 7 credits/i }),
  ).toBeFocused();
  expect(state.proposals).toBe(0);
  await page.getByRole("button", { name: /Confirm.*suggest change/ }).click();
  await expect(page.getByText("Removed", { exact: true })).toBeVisible();
  // The outline is unchanged until the learner applies the proposal.
  await expect(
    page.getByLabel("Title for Variables", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Proposal applied" }),
  ).toBeVisible();
  expect(state.applied).toBe(1);
  await expect(
    page.getByLabel("Title for Variables", { exact: true }),
  ).toHaveCount(0);
  // The answer is stored on the draft, never as a question to answer again.
  const draft = (await (
    await request.get(
      `${apiBase}/v1/outline-drafts/${(state.saved as OutlineDraft).id}`,
      {
        headers: {
          Authorization: `Bearer ${
            (
              await page.evaluate(() =>
                JSON.parse(
                  sessionStorage.getItem("duolify.native-store-fixture")!,
                ),
              )
            ).access_token
          }`,
        },
      },
    )
  ).json()) as OutlineDraft;
  expect(draft.clarifications).toEqual([
    {
      question_id: "prior",
      question: questions[0].text,
      answer: "I already know variables",
    },
  ]);
});

test("skipping every question still lets the learner confirm the outline", async ({
  page,
  request,
}) => {
  const state = await open(page, request, true);
  const chat = page.getByLabel("Outline chat");
  await expect(chat.getByText(questions[0].text)).toBeVisible();
  await chat.getByRole("button", { name: "Skip all questions" }).click();
  await expect(chat.getByText(questions[0].text)).toHaveCount(0);
  await page
    .getByRole("button", { name: "Confirm outline", exact: true })
    .click();
  await expect(
    page.getByText(/Outline confirmed. No course has been created/),
  ).toBeVisible();
  expect(state.proposals).toBe(0);
  await page.getByRole("button", { name: "Review creation cost" }).click();
  await expect(
    page.getByRole("button", { name: "Create outline · up to 55 credits" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Create outline · up to 55 credits" })
    .click();
  await expect(page).toHaveURL(/\/course\/course-fixture$/);
});

test("a brief that settles the outline shows no questions", async ({
  page,
  request,
}) => {
  await open(page, request, false);
  await expect(
    page.getByLabel("Outline chat").getByText("Skip all questions"),
  ).toHaveCount(0);
});
