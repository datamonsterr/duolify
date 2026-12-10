import { test, expect } from "./accounts-fixture";
import type { Locator, Page } from "@playwright/test";

const course = "c4444444-4444-4444-8444-444444444444";
const lesson = "a1111111-1111-4111-8111-111111111111";

test.beforeEach(({ page }) =>
  page.addInitScript(() =>
    localStorage.setItem("duolify.guided.course_steer", "off"),
  ),
);

async function mountPath(
  page: Page,
  size: { width: number; height: number },
  hold?: Promise<void>,
) {
  await page.setViewportSize(size);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/v1/features", (r) =>
    r.fulfill({ json: { lesson_test_tracer_enabled: true } }),
  );
  await page.route(`**/v1/courses/${course}`, (r) =>
    r.fulfill({
      json: {
        id: course,
        title: "Navigation",
        description: "Find your way.",
        units: [
          {
            id: "u1",
            title: "Sky",
            lessons: [{ id: lesson, title: "Coordinates", state: "current" }],
          },
        ],
      },
    }),
  );
  await page.route(`**/v1/courses/${course}/instructions`, async (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({
        json: {
          instructions: [],
          limits: {
            max_characters: 500,
            max_active: 20,
            max_total_characters: 4000,
            adds_per_hour: 10,
          },
          active_count: 0,
          active_characters: 0,
        },
      });
    await hold;
    const input = r.request().postDataJSON();
    return r.fulfill({
      status: 201,
      json: {
        id: "i1",
        text: input.text,
        scope: input.scope,
        status: "active",
      },
    });
  });
  await page.goto(`/course/${course}`);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Navigation",
  );
}

/** Boxes of the visible leaf controls and text blocks inside the dialog. */
async function overlaps(dialog: Locator) {
  return dialog.evaluate((root) => {
    const items = [
      ...root.querySelectorAll<HTMLElement>(
        "h2, h3, p, legend, label, button, input, textarea, [role=alert], [role=status]",
      ),
    ]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        return (
          r.width > 0 &&
          r.height > 0 &&
          s.visibility !== "hidden" &&
          !el.closest("[hidden]")
        );
      })
      .map((el) => ({ el, r: el.getBoundingClientRect() }));
    const out: string[] = [];
    for (let i = 0; i < items.length; i++)
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i],
          b = items[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        // Radio inputs sit inside their label's box on purpose.
        const w = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const h = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (w > 1 && h > 1)
          out.push(
            `${a.el.tagName}:${(a.el.textContent ?? "").slice(0, 24)} x ${b.el.tagName}:${(b.el.textContent ?? "").slice(0, 24)}`,
          );
      }
    return out;
  });
}

for (const [name, size, phone] of [
  ["desktop 1440", { width: 1440, height: 900 }, false],
  ["phone 390", { width: 390, height: 844 }, true],
  ["phone 360", { width: 360, height: 844 }, true],
] as const) {
  test(`E22 UI-4 Steer is a modal ${phone ? "sheet" : "dialog"} with no overlap at ${name}`, async ({
    page,
  }) => {
    await mountPath(page, size);
    const chip = page.getByRole("button", { name: "Steer course" });
    await chip.click();
    const dialog = page.getByRole("dialog", { name: "Steer your course" });
    await expect(dialog).toBeVisible();
    // Phone shows the add form as its own screen (E16-02 two-screen flow).
    if (phone)
      await dialog.getByRole("button", { name: "Add instruction" }).click();
    await expect(page.getByLabel("New instruction")).toBeVisible();
    // Modal: the platform dialog is in the top layer, the path stays behind it.
    expect(await dialog.evaluate((d) => d.matches(":modal"))).toBe(true);
    await expect(page.getByText("Unit 1 · 0 of 1 complete")).toBeVisible();
    const box = (await dialog.boundingBox())!;
    if (phone) {
      expect(box.width).toBeGreaterThanOrEqual(size.width - 1);
      expect(box.y + box.height).toBeGreaterThanOrEqual(size.height - 1);
    } else {
      expect(box.width).toBeLessThanOrEqual(600);
      expect(box.x).toBeGreaterThan(0);
    }
    // Scope radios, counter, one primary.
    await expect(
      dialog.getByRole("radio", { name: /Next lesson/ }),
    ).toBeChecked();
    await expect(
      dialog.getByRole("radio", { name: /Rest of course/ }),
    ).toBeVisible();
    await expect(dialog.getByText(/0 \/ 500/)).toBeVisible();
    await expect(dialog.locator(".duo-button.primary:visible")).toHaveCount(1);
    expect(await overlaps(dialog)).toEqual([]);
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    for (const target of await dialog
      .locator("button:visible, fieldset label:visible")
      .all()) {
      const bounds = await target.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    }
    // On phone the first Escape leaves the add screen (E16-02), the next closes the sheet.
    if (phone) await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(chip).toBeFocused();
  });
}

test("E22 UI-4 Escape does not close while an instruction is being saved", async ({
  page,
}) => {
  let release!: () => void;
  const hold = new Promise<void>((r) => (release = r));
  await mountPath(page, { width: 1440, height: 900 }, hold);
  await page.getByRole("button", { name: "Steer course" }).click();
  const dialog = page.getByRole("dialog", { name: "Steer your course" });
  await page.getByLabel("New instruction").fill("More about navigation");
  await dialog.getByRole("button", { name: "Save instruction" }).click();
  await expect(
    dialog.getByRole("button", { name: "Screening…" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "Close Steer your course" }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  release();
  await expect(dialog.getByText("Active", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
