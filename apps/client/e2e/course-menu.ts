import type { Locator, Page } from "@playwright/test";

/** N1 course overflow menu on the path: open it (once) and return the menu. */
export async function openCourseMenu(page: Page): Promise<Locator> {
  const trigger = page.getByRole("button", { name: "Course actions" });
  if ((await trigger.getAttribute("aria-expanded")) !== "true")
    await trigger.click();
  return page.getByRole("menu", { name: "Course actions" });
}

/** Share, Preview publication draft, Course Cast and Download library live here (two interactions). */
export async function chooseCourseAction(
  page: Page,
  name: string | RegExp,
): Promise<void> {
  const menu = await openCourseMenu(page);
  await menu.getByRole("menuitem", { name }).click();
}

export const courseMenuTrigger = (page: Page) =>
  page.getByRole("button", { name: "Course actions" });
