// Course builder steps through the real UI, shared by the CB20 flows (course-builder.flow.ts).
// Everything goes through the real client, API, database, worker and engine: no page.route mocks.
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { APIRequestContext, Page, TestInfo } from "@playwright/test";
import { sql } from "./stack-ops";
import {
  expect,
  grantCredits,
  live,
  shotsDir,
  signUp,
  stackURL,
  uniqueEmail,
} from "./stack";

const here = path.dirname(fileURLToPath(import.meta.url));

/** Mock-mode screenshots are deterministic and committed; live ones stay in test-results. */
export const screenshotDir = live
  ? path.join(shotsDir, "course-builder")
  : path.join(here, "__screenshots__", "course-builder");

export const guideName = "Biscuit";
export const topic = "Astronomy";

/** Browser console errors and uncaught page errors of the current run, attached on failure. */
export const pageLog: string[] = [];

/** The latest run, so a failed flow can attach the builder session the server holds. */
export const current: { run?: Run } = {};

export type Viewport = "desktop" | "mobile";

export type Run = {
  page: Page;
  request: APIRequestContext;
  info: TestInfo;
  viewport: Viewport;
  /** Latest bearer token the app itself sent: the flow observes, it never signs requests of its own. */
  token: () => string;
  learner: string;
};

/** Screenshot of the current stage: <viewport>-<stage>.png. */
export async function shot(run: Run, stage: string): Promise<void> {
  mkdirSync(screenshotDir, { recursive: true });
  const file = path.join(screenshotDir, `${run.viewport}-${stage}.png`);
  await run.page.screenshot({ path: file });
  await run.info.attach(`${run.viewport}-${stage}`, {
    path: file,
    contentType: "image/png",
  });
}

/** Sign up through the real UI with the builder switched on; ends on /courses/create. */
export async function startRun(
  page: Page,
  request: APIRequestContext,
  info: TestInfo,
  viewport: Viewport,
): Promise<Run> {
  await page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_builder", "on"),
  );
  let token = "";
  pageLog.length = 0;
  page.on("pageerror", (error) => pageLog.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    if (message.type() === "error") pageLog.push(`console: ${message.text()}`);
  });
  page.on("response", async (response) => {
    if (response.status() < 400) return;
    const body = await response
      .text()
      .then((text) => text.slice(0, 300))
      .catch(() => "");
    pageLog.push(
      `${response.status()} ${response.request().method()} ${response.url()} ${body}`,
    );
  });
  page.on("request", (req) => {
    const auth = req.headers().authorization;
    if (auth?.startsWith("Bearer ")) token = auth.slice(7);
  });
  if (viewport === "mobile")
    await page.setViewportSize({ width: 390, height: 844 });
  const learner = await signUp(
    page,
    uniqueEmail(`cb20-${viewport}`),
    undefined,
    "/courses/create",
  );
  await expect(page.getByLabel("Message")).toBeVisible();
  const run: Run = {
    page,
    request,
    info,
    viewport,
    token: () => token,
    learner,
  };
  current.run = run;
  return run;
}

export async function api<T = unknown>(
  run: Run,
  method: "GET" | "POST" | "PUT",
  p: string,
  body?: unknown,
): Promise<{ status: number; body: T }> {
  const response = await run.request.fetch(`${stackURL}${p}`, {
    method,
    headers: { Authorization: `Bearer ${run.token()}` },
    data: body,
  });
  const text = await response.text();
  return {
    status: response.status(),
    body: (text ? JSON.parse(text) : null) as T,
  };
}

export type Session = {
  session_id: string;
  revision: number;
  state: string;
  plan_id: string | null;
  course_id: string | null;
  head_preview_version_id: string | null;
  selected_preview_version_id: string | null;
  answers: Record<string, unknown>;
  turns: { blocks: { type: string; payload: Record<string, unknown> }[] }[];
};

export async function sessionId(page: Page): Promise<string> {
  const id = await page.evaluate(() =>
    sessionStorage.getItem(
      Object.keys(sessionStorage).find((k) =>
        k.startsWith("duolify.builder-session-id:"),
      ) ?? "",
    ),
  );
  expect(id, "builder session id in sessionStorage").toMatch(/^[0-9a-f-]{36}$/);
  return id!;
}

export const session = async (run: Run): Promise<Session> =>
  (
    await api<Session>(
      run,
      "GET",
      `/v1/builder-sessions/${await sessionId(run.page)}`,
    )
  ).body;

/** Topic, purpose and focus: the scripted guided questions. */
export async function guidedQuestions(run: Run): Promise<void> {
  const { page } = run;
  await page.getByLabel("Message").fill(topic);
  await shot(run, "topic");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await shot(run, "guided");
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
}

/** Create the guide Character inline (free) and leave it selected. */
export async function createGuideInline(run: Run): Promise<void> {
  const { page } = run;
  const none = page.getByRole("button", { name: /No character/ });
  await expect(none).toHaveAttribute("aria-pressed", "true");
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
    .fill(guideName);
  await page
    .getByRole("region", { name: "Create a character" })
    .getByRole("button", { name: "Send" })
    .click();
  await page.getByRole("radio", { name: "They/them" }).click({ force: true });
  await shot(run, "guide-creator");
  const saved = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/v1/characters",
    { timeout: live ? 120_000 : 15_000 },
  );
  await page.getByRole("button", { name: "Create character" }).click();
  expect((await saved).status(), "POST /v1/characters (inline guide)").toBe(
    201,
  );
  await expect(
    page.getByText("Character created. Nothing was spent."),
  ).toBeVisible({ timeout: live ? 120_000 : 15_000 });
  await page.getByRole("button", { name: "Done" }).click();
  await expect(
    page.getByRole("button", { name: new RegExp(guideName) }),
  ).toHaveAttribute("aria-pressed", "true");
}

/** Details: shortest duration and pace, 3 minute lessons, two styles, the inline guide. */
export async function detailsStep(run: Run): Promise<void> {
  const { page } = run;
  await page.getByRole("button", { name: "2 weeks" }).click();
  await page.getByRole("button", { name: "3 min" }).click();
  for (let i = 0; i < 6; i += 1)
    await page
      .getByRole("button", { name: "Fewer days" })
      .click({ force: true });
  await expect(page.getByLabel("Days a week")).toHaveText("1");
  await page.getByRole("button", { name: "Stories" }).click();
  await page.getByRole("button", { name: "Quick quizzes" }).click();
  await createGuideInline(run);
  await shot(run, "details");
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
}

/** Make the plan, expand Why, and return the number of planned lessons. */
export async function planStep(run: Run): Promise<number> {
  const { page } = run;
  await page.getByRole("button", { name: "Make a plan" }).click();
  const counts = page.getByText(/\d+ units? · \d+ lessons?/);
  await expect(counts).toBeVisible({ timeout: live ? 180_000 : 30_000 });
  const lessons = Number(/(\d+) lessons/.exec(await counts.innerText())![1]);
  const why = page.getByRole("button", { name: "Why this plan" });
  await why.click();
  await expect(why).toHaveAttribute("aria-expanded", "true");
  await shot(run, "plan");
  return lessons;
}

/** On mobile the preview lives in the sheet's Preview tab; on desktop it is the sidebar. */
export async function previewScope(run: Run) {
  const { page } = run;
  if (run.viewport === "desktop") return page;
  const dialog = page.getByRole("dialog", { name: "Checkpoints and preview" });
  if (!(await dialog.isVisible()))
    await page
      .getByRole("button", { name: "Open checkpoints and preview" })
      .click();
  await dialog.getByRole("tab", { name: /^Preview/ }).click();
  return dialog;
}

export function previewHeading(
  scope: Page | ReturnType<Page["locator"]>,
  n: number,
) {
  return scope.getByRole("heading", { name: new RegExp(`^Lesson 1 .*v${n}$`) });
}

/** Create the course and wait for the free lesson 1 preview to play. */
export async function createAndPreview(run: Run): Promise<void> {
  const { page } = run;
  await page.getByRole("button", { name: "Create course" }).click();
  // Progress strip while the job runs; the mock engine can finish before it is seen.
  const bar = page.getByRole("progressbar", { name: "Working" });
  if (await bar.isVisible({ timeout: 3_000 }).catch(() => false))
    await shot(run, "progress");
  await expect(page.getByText("Lesson 1 is ready (version 1)")).toBeVisible({
    timeout: live ? 300_000 : 60_000,
  });
}

/** Preview v1, narrated by the chosen guide. */
export async function assertPreview(run: Run, version: number): Promise<void> {
  const scope = await previewScope(run);
  await expect(previewHeading(scope, version)).toBeVisible();
  const narration = scope.locator(".preview-slide-narration").first();
  await expect(
    narration.getByText(guideName, { exact: true }).first(),
  ).toBeVisible();
  const frame = scope.frameLocator(`iframe[title^="Lesson 1 preview"]`).first();
  await expect(frame.locator("body")).not.toBeEmpty();
  if (!live)
    await expect(frame.getByRole("heading").first()).toBeVisible({
      timeout: 30_000,
    });
  await shot(run, `preview-v${version}`);
  if (run.viewport === "mobile") await run.page.keyboard.press("Escape");
}

/** Refine with chips and free text, wait for the next version. */
export async function refine(
  run: Run,
  version: number,
  withChips: boolean,
): Promise<void> {
  const { page } = run;
  if (withChips) {
    await page.getByRole("button", { name: "Shorter", exact: true }).click();
    await page.getByRole("button", { name: "More examples" }).click();
  }
  await page.getByLabel("Message").fill("Keep it friendly.");
  await shot(run, `refine-v${version}`);
  await page.getByRole("button", { name: "Update lesson" }).click();
  await expect(
    page.getByText(`Lesson 1 is ready (version ${version + 1})`),
  ).toBeVisible({
    timeout: live ? 300_000 : 60_000,
  });
}

export type Wallet = { purchased: number; reserved: number };
export const wallet = async (run: Run): Promise<Wallet> =>
  (await api<Wallet>(run, "GET", "/v1/credits/wallet")).body;

/**
 * The learner's hold, release and spend entries as `kind:count:sum`. Grants (check-in, daily,
 * purchase) are excluded: only reserving, releasing and spending credits is charging for work.
 */
export async function ledger(run: Run): Promise<string[]> {
  return sql(
    `SELECT kind || ':' || count(*) || ':' || sum(amount) FROM credit_entries
      WHERE learner_id='${run.learner}' AND kind IN ('reserve','release','spend')
      GROUP BY kind ORDER BY kind`,
  );
}

/** Fund the learner (a stand-in purchase), then approve the selected version. */
export async function fundAndApprove(run: Run): Promise<void> {
  const { page } = run;
  const approve = page.getByRole("button", {
    name: "Approve · build the rest",
  });
  await expect(approve).toBeEnabled();
  expect(await grantCredits(run.learner, 2000)).toBe(true);
  await shot(run, "approve-ready");
  await approve.click();
}

/** Wait for "All lessons are built" and assert lesson count, version, speaker and ledger. */
export async function assertBuilt(
  run: Run,
  planned: number,
  selectedVersion: string,
  before: Wallet,
): Promise<void> {
  const { page } = run;
  await expect(page.getByText("All lessons are built")).toBeVisible({
    timeout: live ? 900_000 : 120_000,
  });
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await shot(run, "built");

  const head = await session(run);
  expect(head.state).toBe("built");
  expect(head.selected_preview_version_id).toBe(selectedVersion);
  const course = (
    await api<{
      units: { lessons: { id: string; state: string; content: string }[] }[];
    }>(run, "GET", `/v1/courses/${head.course_id}`)
  ).body;
  const lessons = course.units.flatMap((u) => u.lessons);
  expect(lessons, "lesson count equals the plan").toHaveLength(planned);
  expect(lessons.every((l) => l.content === "ready")).toBe(true);
  expect(lessons[0].state).toBe("current");

  // Lesson 1 is the selected preview version, byte for byte.
  const selected = (
    await api<{ slides: { html: string }[] }>(
      run,
      "GET",
      `/v1/builder-sessions/${head.session_id}/previews/${selectedVersion}`,
    )
  ).body;
  const first = (
    await api<{ slides: { html: string }[] }>(
      run,
      "GET",
      `/v1/lessons/${lessons[0].id}`,
    )
  ).body;
  expect(first.slides.map((s) => s.html)).toEqual(
    selected.slides.map((s) => s.html),
  );

  // Remaining lessons are narrated by the chosen guide (lesson 2 is locked until lesson 1 is
  // passed, so its stored slides are read from the database).
  const speakers = await sql(
    `SELECT DISTINCT seg->>'speaker_label' FROM lesson_slides ls
       JOIN course_lesson_stubs st ON st.id = ls.lesson_stub_id
       JOIN course_units u ON u.id = st.unit_id,
       LATERAL jsonb_array_elements(ls.segments) seg
      WHERE u.course_id='${head.course_id}' AND ls.learner_id='${run.learner}'
        AND (u.position, st.position) = (SELECT u2.position, st2.position FROM course_lesson_stubs st2
              JOIN course_units u2 ON u2.id = st2.unit_id WHERE u2.course_id='${head.course_id}'
              ORDER BY u2.position, st2.position OFFSET 1 LIMIT 1)`,
  );
  expect(speakers, "speaker label on lesson 2").toContain(guideName);

  // Exactly one settlement: one approval, settled, no hold left, one spend taken once.
  const approvals = await sql(
    `SELECT state FROM builder_approvals WHERE session_id='${head.session_id}' ORDER BY created_at`,
  );
  expect(approvals).toEqual(["settled"]);
  const settled = await wallet(run);
  expect(settled.reserved).toBe(0);
  const entries = await ledger(run);
  const spends = entries.filter((row) => row.startsWith("spend:"));
  expect(spends, "exactly one spend entry").toHaveLength(1);
  expect(spends[0]).toMatch(/^spend:1:-\d+$/);
  const net = await sql(
    `SELECT -sum(amount) FROM credit_entries WHERE learner_id='${run.learner}' AND kind IN ('reserve','release','spend')`,
  );
  const quoted = await sql(
    `SELECT max_credits FROM builder_approvals WHERE session_id='${head.session_id}'`,
  );
  expect(Number(net[0]), "charged once, within the quote").toBeGreaterThan(0);
  expect(Number(net[0])).toBeLessThanOrEqual(Number(quoted[0]));
  await page.waitForTimeout(3_000);
  expect(
    await ledger(run),
    "no further ledger entries after settlement",
  ).toEqual(entries);
  expect(await wallet(run)).toMatchObject({
    purchased: settled.purchased,
    reserved: settled.reserved,
  });
  expect(settled.reserved).toBeLessThanOrEqual(before.reserved);
}
