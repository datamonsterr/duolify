import type { APIRequestContext, Page } from "@playwright/test";
import { awaitFirstCheckIn } from "./course";
import { expect, live, localStack, signUp, test, uniqueEmail } from "./stack";

async function openOutline(
  page: Page,
  topic: string,
  {
    settled = false,
    analytics,
    fullTextSettled = false,
  }: { settled?: boolean; analytics?: boolean; fullTextSettled?: boolean } = {},
) {
  const learnerId = await signUp(
    page,
    uniqueEmail("f16"),
    undefined,
    "/courses/create",
  );
  await awaitFirstCheckIn(page);

  if (analytics !== undefined) {
    await page.goto("/settings");
    await page.getByRole("link", { name: "Privacy and data" }).click();
    const settings = page
      .getByRole("main")
      .locator("form")
      .filter({
        has: page.getByRole("button", { name: "Save settings" }),
      });
    await settings
      .getByRole("checkbox", { name: "Analytics" })
      .setChecked(analytics);
    await settings.getByRole("button", { name: "Save settings" }).click();
    await expect(
      page.getByRole("status").filter({ hasText: "Settings saved" }),
    ).toBeVisible();
    await page.goto("/courses/create");
  }

  const skip = page.getByRole("button", { name: "Skip", exact: true });
  const send = page
    .locator(".gc-widget")
    .getByRole("button", { name: "Send", exact: true });
  const topicText = fullTextSettled
    ? "beginner home cooks, knife skills, safe meal prep, weeknight dinners, four-week plan, 10-minute practical lessons, simple ingredients"
    : topic;
  await page
    .getByRole("textbox", { name: "What do you want to learn?" })
    .fill(topicText);
  await send.click();
  if (settled && !fullTextSettled) {
    await page
      .getByRole("textbox", { name: "What do you want from it?" })
      .fill("Order a meal and ask for directions on my first trip to Rome");
    await send.click();
    await page
      .getByRole("textbox", {
        name: "Any topics to include? Separate with commas.",
      })
      .fill("Greetings, restaurant phrases, and asking for directions");
    await send.click();
    await skip.click();
    await page.getByRole("radio", { name: "Beginner", exact: true }).click();
    for (let i = 0; i < 4; i++) await skip.click();
  } else {
    for (let i = 0; i < 8; i++) await skip.click();
  }
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByRole("button", { name: "Review preview cost" }).click();
  const result = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === "/v1/courses/preview" &&
      response.request().method() === "POST",
  );
  await page.getByRole("button", { name: /^Confirm & preview/ }).click();
  const response = await result;
  expect(
    response.ok(),
    `quoted preview returned HTTP ${response.status()}`,
  ).toBe(true);
  const preview = (await response.json()) as {
    clarifying_questions?: {
      question_id: string;
      text: string;
      options: string[];
    }[];
    sample_outline: { title: string; units: { title: string }[] };
  };
  const questions = preview.clarifying_questions ?? [];
  if (settled) {
    expect(questions).toEqual([]);
  } else {
    expect(
      questions.length,
      `clarifying question count for ${topic}`,
    ).toBeGreaterThanOrEqual(1);
    expect(questions.length).toBeLessThanOrEqual(3);
  }
  expect(preview.sample_outline.title).toBe(topicText);
  await page.getByRole("button", { name: "Review sample outline" }).click();
  if (settled) {
    await page
      .getByRole("button", { name: "Save outline", exact: true })
      .click();
  }
  await expect(
    page.getByRole("heading", { name: "Outline chat" }),
  ).toBeVisible();
  return { learnerId, preview, questions, chat: page.locator(".outline-chat") };
}

async function expectQuestions(
  open: Awaited<ReturnType<typeof openOutline>>,
  topic: string,
) {
  const { questions } = open;
  for (const { text, options } of questions) {
    if (!topic.includes("cooking")) {
      expect([text, ...options].join(" ")).not.toMatch(
        /cook|kitchen|baking|dish/i,
      );
    }
    expect(options.length).toBeGreaterThanOrEqual(2);
    expect(options.length).toBeLessThanOrEqual(4);
    const group = open.chat.getByRole("group", { name: text });
    await expect(group).toBeVisible();
    await expect(group.getByRole("button")).toHaveCount(options.length);
    for (const option of options) {
      await expect(
        group.getByRole("button", { name: option, exact: true }),
      ).toBeVisible();
    }
  }
  await expect(
    open.chat.getByRole("button", { name: "Skip all questions" }),
  ).toBeVisible();
  return questions;
}

type CapturedEvent = {
  event: string;
  distinct_id: string;
  properties: Record<string, unknown>;
};

async function capturedEvents(request: APIRequestContext, learnerId: string) {
  const response = await request.get("/__e2e/analytics/events");
  expect(response.ok()).toBe(true);
  return ((await response.json()) as CapturedEvent[]).filter(
    (event) => event.distinct_id === learnerId,
  );
}

test.skip(
  live || !localStack,
  "Requires the local mock stack and analytics sink",
);

test.describe("F16d Arabic course creation locale", () => {
  test.use({ flowId: "F16d" });
  test("keeps Arabic from Courses through preview and outline", async ({
    page,
    flow,
  }) => {
    await signUp(page, uniqueEmail("f16d"), flow, "/courses");
    await awaitFirstCheckIn(page, flow);
    await page.getByRole("button", { name: "Language" }).click();
    const localeSave = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/v1/me/settings" &&
        response.request().method() === "POST",
    );
    await page.getByRole("menuitemradio", { name: "العربية" }).click();
    expect((await localeSave).ok()).toBe(true);
    const expectArabic = async () => {
      await expect
        .poll(() =>
          page.evaluate(() => [
            document.documentElement.lang,
            document.documentElement.dir,
          ]),
        )
        .toEqual(["ar", "rtl"]);
    };
    await expectArabic();
    await page.reload();
    await expectArabic();
    await page
      .getByRole("toolbar", { name: "الدورات" })
      .getByRole("link", { name: "أنشئ دورة" })
      .click();
    await expectArabic();

    await page.locator('input[type="text"]').fill("teach me cooking");
    await page.locator('input[type="text"]').press("Enter");
    for (let i = 0; i < 12; i++) {
      const skip = page.getByRole("button", { name: "تخطَّ", exact: true });
      if (!(await skip.count())) break;
      await skip.click();
    }
    await page.getByRole("button", { name: "تأكيد", exact: true }).click();
    await expectArabic();
    await page.getByRole("button", { name: "راجع تكلفة المعاينة" }).click();
    await page.getByRole("button", { name: /أكّد وأنشئ المعاينة/ }).click();
    await expect(
      page.getByRole("heading", { name: "معاينة الدورة" }),
    ).toBeVisible({ timeout: 120_000 });
    await expectArabic();
    await page.getByRole("button", { name: "مراجعة المخطط النموذجي" }).click();
    await expect(
      page.getByRole("heading", { name: "مخطط نموذجي" }),
    ).toBeVisible();
    await expectArabic();
    await flow.step("Arabic outline");
  });
});

test.describe("F16a outline clarification answer", () => {
  test.use({ flowId: "F16a" });
  test("F16a vague Python brief, quoted answer and applied outline proposal", async ({
    page,
    request,
    flow,
  }) => {
    const topic = "Python programming";
    const open = await openOutline(page, topic, { analytics: true });
    const [question] = await expectQuestions(open, topic);
    const read = () => capturedEvents(request, open.learnerId);
    await expect
      .poll(
        async () =>
          (await read()).filter(
            ({ event }) => event === "outline_clarify_shown",
          ).length,
        {
          timeout: 20_000,
        },
      )
      .toBe(1);
    expect(
      (await read()).find(({ event }) => event === "outline_clarify_shown")
        ?.properties,
    ).toMatchObject({
      source: "client",
      question_count: open.questions.length,
    });
    await flow.step("questions and quick replies");

    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST")
        requests.push(new URL(request.url()).pathname);
    });
    const oldTitle = open.preview.sample_outline.units[0].title;
    const title = page.getByLabel(`Title for ${oldTitle}`, { exact: true });
    await expect(title).toBeVisible();
    await open.chat
      .getByRole("button", { name: "Everyday examples", exact: true })
      .click();
    await expect(
      open.chat.getByRole("status").filter({ hasText: /up to \d+ credits/i }),
    ).toBeVisible();
    expect(requests).toContain("/v1/outline-proposals/quote");
    expect(requests).not.toContain("/v1/outline-proposals");
    await flow.step("quoted outline change");

    const delivery = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === "/v1/outline-proposals" &&
        response.request().method() === "POST",
    );
    await open.chat
      .getByRole("button", { name: "Confirm & suggest change" })
      .click();
    const proposal = await delivery;
    expect(
      proposal.ok(),
      `quoted proposal returned HTTP ${proposal.status()}`,
    ).toBe(true);
    expect(proposal.request().postDataJSON().request).toContain(
      "Everyday examples",
    );
    await expect(
      open.chat.getByText("Retitled", { exact: true }),
    ).toBeVisible();
    await expect(
      open.chat.getByRole("textbox", { name: "Ask for an outline change" }),
    ).toHaveValue(/Everyday examples/);
    await expect(title).toBeVisible();
    await open.chat.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(
      open.chat.getByRole("status").filter({ hasText: "Proposal applied" }),
    ).toBeVisible();
    await expect(title).toHaveCount(0);
    await expect(
      page.getByLabel("Title for Everyday examples", { exact: true }),
    ).toBeVisible();
    await flow.step("applied outline change");

    await page.reload();
    await page.getByRole("button", { name: "Resume saved outline" }).click();
    await expect(
      page.getByLabel("Title for Everyday examples", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Confirm outline", exact: true })
      .click();
    await expect(page.getByText(/Outline confirmed/)).toBeVisible();
    await flow.step("reload, resume and confirm the answer-shaped outline");

    await expect
      .poll(async () => (await read()).map(({ event }) => event).sort(), {
        timeout: 20_000,
      })
      .toEqual(["outline_clarify_answered", "outline_clarify_shown"]);
    const events = await read();
    expect(
      events.find(({ event }) => event === "outline_clarify_shown")?.properties,
    ).toMatchObject({
      source: "client",
      question_count: open.questions.length,
    });
    expect(
      events.find(({ event }) => event === "outline_clarify_answered")
        ?.properties,
    ).toMatchObject({ source: "api", skipped: false });
    for (const privateText of [
      topic,
      question.question_id,
      question.text,
      question.options[0],
      "Everyday examples",
    ]) {
      expect(JSON.stringify(events)).not.toContain(privateText);
    }
  });
});

test.describe("F16b settled outline brief", () => {
  test.use({ flowId: "F16b" });
  test("F16b settled Italian brief needs no outline clarification", async ({
    page,
    flow,
  }) => {
    const { chat } = await openOutline(page, "Italian", { settled: true });
    await expect(
      chat.getByRole("region", { name: "A few quick questions" }),
    ).toHaveCount(0);
    await expect(
      chat.getByRole("button", { name: "Skip all questions" }),
    ).toHaveCount(0);
    await flow.step("settled outline ready to confirm");
  });

  test("F16b complete free-text brief needs no outline clarification", async ({
    page,
    flow,
  }) => {
    const { chat } = await openOutline(page, "Cooking", {
      settled: true,
      fullTextSettled: true,
    });
    await expect(
      chat.getByRole("region", { name: "A few quick questions" }),
    ).toHaveCount(0);
    await flow.step("free-text brief settles outline");
  });
});

test.describe("F16c skip outline clarification", () => {
  test.use({ flowId: "F16c" });
  test("F16c vague cooking brief can skip all questions and create a course", async ({
    page,
    request,
    flow,
  }) => {
    const topic = "teach me cooking";
    const open = await openOutline(page, topic, { analytics: true });
    await expectQuestions(open, topic);
    const skip = open.chat.getByRole("button", { name: "Skip all questions" });
    await skip.click();
    await expect(skip).toHaveCount(0);
    await expect
      .poll(async () =>
        (await capturedEvents(request, open.learnerId)).filter(
          ({ event }) => event === "outline_clarify_answered",
        ),
      )
      .toMatchObject([{ properties: { source: "api", skipped: true } }]);
    await page
      .getByRole("button", { name: "Confirm outline", exact: true })
      .click();
    await page.getByRole("button", { name: "Review creation cost" }).click();
    await page.getByRole("button", { name: /^Create outline/ }).click();
    await expect(page).toHaveURL(/\/course\/[a-f0-9-]{36}$/, {
      timeout: 90_000,
    });
    await expect(
      page.getByRole("heading", { name: topic, exact: true }),
    ).toBeVisible();
    await flow.step("created course after skipping clarification");
  });

  test("F16c clarifications and outline actions stay visible on a narrow screen", async ({
    page,
    flow,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const open = await openOutline(page, "teach me cooking");
    await expectQuestions(open, "teach me cooking");
    await expect(
      page.getByRole("button", { name: "Save outline", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Confirm outline", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Back to preview", exact: true }),
    ).toBeVisible();
    await flow.step("narrow outline shows clarifications and actions");
  });

  test("F16c analytics opt-out suppresses clarification events", async ({
    page,
    request,
  }) => {
    const open = await openOutline(page, "teach me cooking", {
      analytics: false,
    });
    await expectQuestions(open, "teach me cooking");
    await page.waitForTimeout(1_000);
    expect(
      (await capturedEvents(request, open.learnerId)).some(
        ({ event }) => event === "outline_clarify_shown",
      ),
    ).toBe(false);
  });
});
