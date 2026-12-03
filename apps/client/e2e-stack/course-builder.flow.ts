// CB20 (openspec/changes/course-builder-chat): the complete course builder through the real
// client, API, database, worker and engine, in mock (deterministic, CI) and live (E2E_LIVE=1)
// provider modes. Screenshots land in __screenshots__/course-builder (mock) and test-results (live).
import { writeFileSync } from "node:fs";
import {
  assertBuilt,
  assertPreview,
  createAndPreview,
  detailsStep,
  fundAndApprove,
  guidedQuestions,
  planStep,
  previewHeading,
  current,
  pageLog,
  previewScope,
  refine,
  session,
  sessionId,
  shot,
  startRun,
  wallet,
  ledger,
  type Run,
  type Session,
} from "./course-builder";
import { engineProviderMode, stackCompose, stackLogs } from "./stack-ops";
import { liveSkipReason } from "./provider-mode";
import { expect, live, localStack, test as base } from "./stack";

const test = base;
test.use({ flowId: "CB20" });

// Server logs ride along with every failure.
test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus) {
    await info.attach("page-url", {
      body: page.url(),
      contentType: "text/plain",
    });
    await info.attach("page-log", {
      body: pageLog.join("\n") || "(empty)",
      contentType: "text/plain",
    });
    const held = await session(current.run!).catch((e) => `unreadable: ${e}`);
    const heldFile = info.outputPath("builder-session.json");
    writeFileSync(heldFile, JSON.stringify(held, null, 1));
    await info.attach("builder-session", {
      path: heldFile,
      contentType: "application/json",
    });
    await info.attach("stack-logs", {
      body: await stackLogs(),
      contentType: "text/plain",
    });
  } else {
    // The stack serves the production Content-Security-Policy (no eval): a blocked script,
    // frame or runtime-compiled schema anywhere in the flow is a defect even if the UI recovered.
    expect(
      pageLog.filter((line) =>
        /Content Security Policy|Refused to|Error compiling schema/i.test(line),
      ),
      "Content-Security-Policy violations",
    ).toEqual([]);
  }
});

/** Brief, plan, create, refine twice, pick a version, fund, approve, verify. */
async function completeBuilder(run: Run): Promise<void> {
  const { page } = run;
  const before = await wallet(run);
  const ledgerBefore = await ledger(run);
  await guidedQuestions(run);
  await detailsStep(run);
  await page.getByRole("button", { name: "Make a plan" }).waitFor();
  const planned = await planStep(run);
  expect(planned).toBeGreaterThanOrEqual(2);

  await createAndPreview(run);
  await assertPreview(run, 1);
  const v1 = (await session(run)).head_preview_version_id!;
  // Nothing was charged for the plan or for lesson 1.
  expect(await ledger(run), "free until Approve").toEqual(ledgerBefore);

  // Refine with chips and text: v2, with a diff against v1.
  await refine(run, 1, true);
  await expect(page.getByText("Changes").first()).toBeVisible();
  const v2 = (await session(run)).head_preview_version_id!;
  expect(v2).not.toBe(v1);
  await assertPreview(run, 2);
  await shot(run, "diff-v2");

  // Switch v1 and v2: each plays its own manifest, the head stays v2.
  const scope = await previewScope(run);
  const group = scope.getByRole("group", { name: "Version" });
  await group.getByRole("button", { name: "v1", exact: true }).click();
  await expect(previewHeading(scope, 1)).toBeVisible();
  await expect(
    group.getByRole("button", { name: "v1", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await shot(run, "switch-v1");
  await group.getByRole("button", { name: "v2", exact: true }).click();
  await expect(previewHeading(scope, 2)).toBeVisible();
  await shot(run, "switch-v2");
  if (run.viewport === "mobile") await page.keyboard.press("Escape");
  expect((await session(run)).selected_preview_version_id).toBe(v2);
  expect(await ledger(run), "refining is free").toEqual(ledgerBefore);

  await fundAndApprove(run);
  await assertBuilt(run, planned, v2, before);
  const after = await ledger(run);
  expect(
    after.length,
    "ledger gained the purchase and one settlement",
  ).toBeGreaterThan(ledgerBefore.length);
}

test("builder_stack_provider_mode", async ({ request }) => {
  test.skip(
    !localStack,
    "provider mode is read from the local stack's engine container",
  );
  expect(await engineProviderMode()).toBe(live ? "live" : "mock");
  const features = await request.get("/v1/features");
  expect(features.ok()).toBeTruthy();
});

test("builder_complete_mock", async ({ page, request }, info) => {
  test.skip(live, "mock mode only: live output is not deterministic");
  test.setTimeout(300_000);
  await completeBuilder(await startRun(page, request, info, "desktop"));
});

test("builder_complete_live", async ({ page, request }, info) => {
  const reason = liveSkipReason(process.env);
  test.skip(reason !== null, reason ?? "");
  test.setTimeout(1_500_000);
  await completeBuilder(await startRun(page, request, info, "desktop"));
});

test("builder_mobile_complete", async ({ page, request }, info) => {
  test.skip(live, "mobile layout is checked in mock mode");
  test.setTimeout(300_000);
  const run = await startRun(page, request, info, "mobile");
  const strip = page.getByRole("button", {
    name: "Open checkpoints and preview",
  });
  await expect(strip).toBeVisible();
  await shot(run, "start");
  await completeBuilder(run);
  await strip.click();
  const dialog = page.getByRole("dialog", { name: "Checkpoints and preview" });
  await expect(dialog.getByRole("tab", { name: /^Checkpoints/ })).toBeVisible();
  await dialog.getByRole("tab", { name: /^Checkpoints/ }).click();
  await expect(
    dialog.getByRole("tabpanel", { name: /^Checkpoints/ }),
  ).toBeVisible();
  await shot(run, "checkpoints-sheet");
  expect(
    await page.evaluate(() => document.body.scrollWidth <= innerWidth),
  ).toBe(true);
});

test("builder_resume_conflict", async ({ page, request, context }, info) => {
  test.skip(live, "deterministic conflict check runs in mock mode");
  test.setTimeout(180_000);
  const run = await startRun(page, request, info, "desktop");
  await page.getByLabel("Message").fill("Astronomy");
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await expect(
    page.locator(".bb-receipt", { hasText: "Purpose: Just for fun" }),
  ).toBeVisible();
  const id = await sessionId(page);
  const before = await session(run);

  // A second tab resumes the same draft and changes an earlier answer.
  const second = await context.newPage();
  await second.addInitScript(
    ([key, value]) => sessionStorage.setItem(key, value),
    [`duolify.builder-session-id:${run.learner}`, id],
  );
  await second.goto("/courses/create");
  const receipt = second.locator(".bb-receipt", {
    hasText: "Purpose: Just for fun",
  });
  await expect(receipt).toBeVisible();
  await receipt.getByRole("button", { name: "Edit" }).click();
  await second.getByRole("button", { name: "For work" }).click();
  await expect(
    second.locator(".bb-receipt", { hasText: "Purpose: For work" }),
  ).toBeVisible();
  const newer = await session(run);
  expect(newer.revision).toBeGreaterThan(before.revision);

  // The first tab is stale. Its next answer must not overwrite the newer one: the app adopts the
  // canonical head and shows the other tab's answer.
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: /^Continue/ }).click();
  await expect(
    page.locator(".bb-receipt", { hasText: "Purpose: For work" }),
  ).toBeVisible({ timeout: 15_000 });
  await shot(run, "resume-conflict");
  const settled: Session = await session(run);
  expect(settled.answers.purpose).toBe(newer.answers.purpose);
  expect(settled.revision).toBeGreaterThanOrEqual(newer.revision);
  await second.close();
});

test("builder_failure_recovery", async ({ page, request }, info) => {
  test.skip(live, "an engine outage is forced in mock mode");
  test.skip(!localStack, "needs docker access to the local stack");
  test.setTimeout(300_000);
  const run = await startRun(page, request, info, "desktop");
  await guidedQuestions(run);
  await detailsStep(run);
  await page.getByRole("button", { name: "Make a plan" }).waitFor();
  let healed = false;
  try {
    await stackCompose("stop", "engine");
    await page.getByRole("button", { name: "Make a plan" }).click();
    // The server records the failure as a status.error turn; the plan request itself answers 5xx.
    await expect
      .poll(async () => (await session(run)).state, { timeout: 90_000 })
      .toBe("plan_failed");
    // The builder refetches after the failed request: the saved error turn shows without a reload.
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await expect(page.getByText("Your answer was not saved")).toHaveCount(0);
    await shot(run, "failure");
    // Resuming shows the saved status.error turn with its retry action.
    await page.reload();
    const error = page
      .getByRole("alert")
      .filter({ hasText: "This step is unavailable right now." });
    await expect(error).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
    await shot(run, "failure-resumed");

    await stackCompose(
      "up",
      "--detach",
      "--wait",
      "--wait-timeout",
      "120",
      "engine",
    );
    healed = true;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByText(/\d+ units? · \d+ lessons?/)).toBeVisible({
      timeout: 60_000,
    });
    await shot(run, "recovered");
    expect((await session(run)).state).toBe("plan_ready");
  } finally {
    // Guaranteed: the engine is back for every later flow.
    if (!healed)
      await stackCompose(
        "up",
        "--detach",
        "--wait",
        "--wait-timeout",
        "120",
        "engine",
      );
  }
});
