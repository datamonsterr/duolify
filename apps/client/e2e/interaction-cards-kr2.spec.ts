// KR-2 checkpoint interaction cards: Guess first, Explain why and Free recall. The real API serves
// the fixture Lesson with three cards (POST /test/interactions/fixture); grading is the fixture
// grader (an idea is present when the answer names its id; "grader-down" fails like the Engine).
import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./native-store-fixture";
import { VIEWPORTS, setup } from "./anchored-helpers";
import { apiBase, webBase } from "./servers";
import { mock } from "./voice-helpers";

const vp = VIEWPORTS[0];
const card = (page: Page) => page.getByTestId("interaction-card");
const slideTime = (page: Page) =>
  page.getByRole("slider", { name: "Slide time" });
const skip = (page: Page) =>
  card(page).getByRole("button", { name: "Skip" }).click();

test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
  permissions: ["microphone"],
});

async function open(page: Page, request: APIRequestContext, tag: string) {
  await setup(page, request, vp, tag);
  await page.goto(`${webBase}/profile`);
  const tokens = await page.evaluate(() =>
    JSON.parse(sessionStorage.getItem("duolify.native-store-fixture")!),
  );
  const headers = { Authorization: `Bearer ${tokens.access_token}` };
  const seeded = await request.post(`${apiBase}/test/interactions/fixture`, {
    headers,
  });
  expect(seeded.status()).toBe(201);
  const { lesson_id } = await seeded.json();
  await page.goto(`${webBase}/lesson/${lesson_id}?returnTo=%2Fcourses`);
  await expect(page.getByText("Slide 1 of 3")).toBeVisible();
  const credits = async () =>
    (await request.get(`${apiBase}/v1/me/credits`, { headers })).json();
  // The closing cards wait for the Slide to end, so seek near its end and let it play out.
  const finishSlide = async () => {
    await page.getByRole("button", { name: "Pause", exact: true }).click();
    await slideTime(page).fill("2600");
    await page.getByRole("button", { name: "Play", exact: true }).click();
  };
  const toSlide = async (n: number) => {
    for (let i = 1; i < n; i++) {
      await page.getByRole("button", { name: "Next", exact: true }).click();
      await expect(page.getByText(`Slide ${i + 1} of 3`)).toBeVisible();
    }
  };
  return { credits, finishSlide, toSlide };
}

test("a wrong guess says Let's find out, resumes the Slide and changes no score or Credits", async ({
  page,
  request,
}) => {
  const { credits } = await open(page, request, "guess-wrong");
  const before = await credits();
  const writes: string[] = [];
  page.on("request", (r) => {
    if (r.method() !== "GET") writes.push(new URL(r.url()).pathname);
  });
  await expect(card(page)).toHaveAttribute("data-kind", "guess_first");
  // The Slide is paused behind the card.
  await expect(
    page.getByRole("button", { name: "Play", exact: true }),
  ).toBeVisible();
  expect(Number(await slideTime(page).inputValue())).toBeLessThan(500);
  await page.getByRole("button", { name: "The stars travel" }).click();
  await expect(page.getByText("Let's find out")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true }),
  ).toBeVisible();
  await expect
    .poll(async () => Number(await slideTime(page).inputValue()))
    .toBeGreaterThan(300);
  expect(await credits()).toEqual(before);
  expect(writes.filter((p) => /\/(test|answers?|grade)$/.test(p))).toEqual([]);
});

test("Skip closes the Guess first card and the Slide plays", async ({
  page,
  request,
}) => {
  await open(page, request, "guess-skip");
  await skip(page);
  await expect(card(page)).toHaveCount(0);
  await expect
    .poll(async () => Number(await slideTime(page).inputValue()))
    .toBeGreaterThan(300);
});

test("Explain why by text shows the graded coverage and never gates the test link", async ({
  page,
  request,
}) => {
  const { finishSlide, toSlide } = await open(page, request, "explain-text");
  await skip(page);
  await toSlide(2);
  await finishSlide();
  await expect(card(page)).toHaveAttribute("data-kind", "explain_why");
  await page
    .getByRole("textbox", { name: "Your answer" })
    .fill("They are far away");
  const graded = page.waitForRequest(/interactions\/explain_why\/grade$/);
  await page.getByRole("button", { name: "Check my answer" }).click();
  expect((await graded).postDataJSON()).toEqual({
    answer: "They are far away",
    input: "text",
  });
  const ideas = page.getByTestId("graded").getByRole("listitem");
  await expect(ideas.nth(0)).toHaveAttribute("data-status", "present");
  await expect(ideas.nth(1)).toHaveAttribute("data-status", "absent");
  await expect(page.getByText("You covered 1 of 2 key ideas.")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(card(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Slide 3 of 3")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Take lesson test" }),
  ).toBeEnabled();
});

test("Explain why by voice sends input voice and only the transcript to the grader", async ({
  page,
  request,
}) => {
  const { finishSlide, toSlide } = await open(page, request, "explain-voice");
  await mock(page, { transcript: "Stars are far away and light has a speed" });
  await page.evaluate(() =>
    localStorage.setItem("duolify.voice.explained", "1"),
  );
  await skip(page);
  await toSlide(2);
  await finishSlide();
  const mic = page.getByTestId("voice-mic");
  await expect(mic).toHaveAttribute("aria-disabled", "false");
  // Hold Space on the focused microphone, like push-to-talk.
  await mic.focus();
  await page.keyboard.down(" ");
  await expect(page.getByTestId("voice-timer")).toBeVisible();
  await page.waitForTimeout(1600);
  await page.keyboard.up(" ");
  await expect(page.getByRole("textbox", { name: "Your answer" })).toHaveValue(
    "Stars are far away and light has a speed",
  );
  const graded = page.waitForRequest(/interactions\/explain_why\/grade$/);
  await page.getByRole("button", { name: "Check my answer" }).click();
  const body = (await graded).postDataJSON();
  expect(body.input).toBe("voice");
  expect(Object.keys(body).sort()).toEqual(["answer", "input"]);
  const ideas = page.getByTestId("graded").getByRole("listitem");
  await expect(ideas.nth(0)).toHaveAttribute("data-status", "present");
  await expect(ideas.nth(1)).toHaveAttribute("data-status", "present");
});

test("Free recall grades the key points and the model answer follows", async ({
  page,
  request,
}) => {
  const { finishSlide, toSlide } = await open(page, request, "recall");
  await skip(page);
  await toSlide(2);
  await finishSlide();
  await skip(page);
  await expect(card(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Slide 3 of 3")).toBeVisible();
  await finishSlide();
  await expect(card(page)).toHaveAttribute("data-kind", "free_recall");
  await page
    .getByRole("textbox", { name: "Your answer" })
    .fill("Earth rotates and the sky apparent motion");
  await page.getByRole("button", { name: "Check my answer" }).click();
  const ideas = page.getByTestId("graded").getByRole("listitem");
  await expect(ideas.nth(0)).toHaveAttribute("data-status", "absent");
  await expect(ideas.nth(1)).toHaveAttribute("data-status", "present");
  await expect(page.getByText("Model answer")).toBeVisible();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(card(page)).toHaveCount(0);
});

test("Skip works on every card and the lesson test stays reachable", async ({
  page,
  request,
}) => {
  const { finishSlide, toSlide } = await open(page, request, "skip-all");
  await skip(page);
  await toSlide(2);
  await finishSlide();
  await skip(page);
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await finishSlide();
  await expect(card(page)).toHaveAttribute("data-kind", "free_recall");
  await skip(page);
  await expect(card(page)).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "Take lesson test" }),
  ).toBeEnabled();
});

test("when grading fails the card shows the model answer as a checklist the Learner ticks", async ({
  page,
  request,
}) => {
  const { finishSlide, toSlide } = await open(page, request, "grader-fail");
  await skip(page);
  await toSlide(2);
  await finishSlide();
  await page.getByRole("textbox", { name: "Your answer" }).fill("grader-down");
  await page.getByRole("button", { name: "Check my answer" }).click();
  const list = page.getByTestId("self-check");
  await expect(list).toBeVisible();
  await expect(page.getByText("Model answer")).toBeVisible();
  const boxes = list.getByRole("checkbox");
  await expect(boxes).toHaveCount(2);
  await boxes.nth(0).check();
  await expect(boxes.nth(0)).toBeChecked();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(card(page)).toHaveCount(0);
});

test("offline, Guess first works and free-text cards show the self-check list", async ({
  page,
  request,
  context,
}) => {
  const { finishSlide, toSlide } = await open(page, request, "offline");
  await expect(card(page)).toHaveAttribute("data-kind", "guess_first");
  // Guess first needs no network: answer it offline.
  await context.setOffline(true);
  await page.getByRole("button", { name: "The stars travel" }).click();
  await expect(page.getByText("Let's find out")).toBeVisible();
  await context.setOffline(false);
  await toSlide(2);
  await expect(slideTime(page)).toBeEnabled();
  // Free-text cards cannot be graded offline: they show the self-check list at once.
  await context.setOffline(true);
  await finishSlide();
  await expect(card(page)).toHaveAttribute("data-kind", "explain_why");
  await expect(page.getByTestId("self-check")).toBeVisible();
  await expect(page.getByText(/You're offline/)).toBeVisible();
  await context.setOffline(false);
});
