import { briefToPreviewQuote } from "./course";
import { expect, grantCredits, signUp, test, uniqueEmail } from "./stack";

test.use({ flowId: "F9" });

test(
  "F9 credits: first check-in, wallet, quote before a paid action, purchase",
  {
    annotation: {
      type: "flow",
      description:
        "F9 Credits: first daily check-in, wallet, quote before a paid action, purchase",
    },
  },
  async ({ page, flow }) => {
    const learner = await signUp(
      page,
      uniqueEmail("f9"),
      undefined,
      "/credits",
    );
    // First open of the day: the daily check-in grants Credits once (ADR 0020).
    await expect(
      page
        .getByRole("status")
        .filter({ hasText: /^\+\d[\d,]* Credits · daily check-in/ }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("meter", { name: "Daily free credits" }),
    ).toBeVisible();
    await expect(
      page
        .locator(".wallet-row")
        .filter({ hasText: /^Check-in credits\s*\d[\d,]*$/ }),
    ).toBeVisible();
    await expect(page.getByText("+500")).toHaveCount(0);
    await flow.step("wallet of a new learner after the first check-in");

    // A course preview is a paid action: its quote is shown before anything is charged,
    // and the first check-in covers it.
    await page.goto("/courses/create");
    await briefToPreviewQuote(page);
    const confirm = page.getByRole("button", { name: /^Confirm & preview/ });
    const disclosure = page.locator(".course-preview details");
    await expect(disclosure).toHaveJSProperty("open", false);
    const details = disclosure.locator(".pricing-details-body");
    await expect(details).toContainText(/Pricing version/);
    await expect(details).toBeHidden();
    await disclosure.locator("summary").click();
    await expect(details).toBeVisible();
    await expect(details.locator("time")).toBeVisible();
    await disclosure.locator("summary").click();
    await expect(details).toBeHidden();
    await expect(confirm).toBeEnabled();
    await expect(
      page.getByText("Not enough eligible paid credits. Your brief is kept."),
    ).toHaveCount(0);
    await flow.step("quote shown before a paid action, covered by check-in");

    // A new learner can no longer reach the insufficient-credits state without spending
    // the check-in first; the mocked suite covers that path (pricing and credits specs).
    // Stand-in for a completed purchase (card payments are off outside test builds).
    test.fixme(
      !(await grantCredits(learner, 500)),
      "no grant mechanism on this target: set E2E_STACK_GRANT_COMMAND to fund a learner",
    );
    await page.goto("/credits");
    await expect(page.getByText("+500")).toBeVisible();
    await flow.step("wallet after purchase");
    // The sidebar block reads the same wallet.
    const stats = page.getByRole("group", { name: "Your progress" });
    await expect(
      stats.getByRole("link", { name: /^\d[\d,]* credits$/ }),
    ).toBeVisible();
    await expect(stats.getByText("\u2013")).not.toHaveCount(3);
    await flow.step("sidebar shows the funded balance");
  },
);
