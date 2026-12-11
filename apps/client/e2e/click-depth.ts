// Click-depth gate (openspec ux-information-architecture, "Click depth from Home").
// A case starts on Home and reaches a main function with counted clicks only.
import { expect, type Locator, type Page } from "@playwright/test";

export const maxClicks = 4;

/** Counts every pointer activation of a user path. */
export class ClickCounter {
  count = 0;

  async click(target: Locator) {
    await target.click();
    this.count += 1;
  }
}

export type ClickContext = {
  page: Page;
  /** Below 48rem: bottom tabs instead of the sidebar. */
  mobile: boolean;
  click: (target: Locator) => Promise<void>;
};

/** One row of the click-depth table. Add a main function by adding a row. */
export type ClickCase = {
  name: string;
  /** The user path from Home. No `page.goto`: every move is a counted click. */
  walk: (context: ClickContext) => Promise<void>;
  /** Visible once the function's screen is shown. */
  target: (page: Page) => Locator;
};

const main = (page: Page) =>
  page.getByRole("navigation", { name: "Main", exact: true });
/** A primary destination: sidebar link on desktop, bottom tab on a phone. */
const primary = (page: Page, name: string | RegExp) =>
  main(page).getByRole("link", { name, exact: true });
const heading = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const profileHub = (page: Page) =>
  page.getByRole("navigation", { name: "Account", exact: true });
const currentLesson = (page: Page) =>
  page.getByRole("main").locator(".path a.node.current");

export const clickCases: ClickCase[] = [
  {
    name: "start or continue a lesson",
    walk: ({ page, click }) => click(currentLesson(page)),
    target: (page) => page.locator('iframe[title="Slide 1"]'),
  },
  {
    name: "create a course",
    walk: async ({ page, click }) => {
      await click(primary(page, "Courses"));
      await click(
        page
          .getByRole("main")
          .getByRole("link", { name: "Create a course", exact: true }),
      );
    },
    target: (page) => page.locator("h1#create-course-title"),
  },
  {
    name: "open another course",
    walk: async ({ page, click }) => {
      await click(primary(page, "Courses"));
      await click(
        page.getByRole("main").getByRole("link", { name: /Plant science/ }),
      );
    },
    target: (page) => heading(page, "Plant science"),
  },
  {
    name: "streak",
    walk: ({ page, click }) =>
      click(page.getByRole("link", { name: "3 day streak", exact: true })),
    target: (page) => heading(page, /streak|progress/i),
  },
  {
    name: "friends",
    walk: ({ page, click }) => click(primary(page, "Friends")),
    target: (page) => heading(page, "Friends"),
  },
  {
    name: "leagues",
    walk: async ({ page, click }) => {
      await click(primary(page, "Friends"));
      await click(
        page
          .getByRole("main")
          .getByRole("link", { name: "Leagues", exact: true }),
      );
    },
    target: (page) => heading(page, "Leagues"),
  },
  {
    name: "credits wallet",
    walk: ({ page, click }) =>
      click(page.getByRole("link", { name: /^(\d+ )?credits/i }).first()),
    target: (page) => heading(page, "Credits"),
  },
  {
    name: "buy credits",
    walk: async ({ page, click }) => {
      await click(page.getByRole("link", { name: /^(\d+ )?credits/i }).first());
      await click(page.getByRole("button", { name: "Get credits" }));
    },
    target: (page) =>
      page.getByRole("group", { name: "Choose a credit pack", exact: true }),
  },
  {
    name: "profile",
    walk: ({ page, click }) => click(primary(page, "Profile")),
    target: (page) => heading(page, "Profile"),
  },
  {
    name: "ask the tutor",
    walk: async ({ page, click }) => {
      await click(currentLesson(page));
      await click(page.getByRole("button", { name: "Ask tutor", exact: true }));
    },
    target: (page) => page.getByText("Ask anything about this course"),
  },
  {
    name: "quick notes",
    walk: ({ page, mobile, click }) =>
      click(primary(page, mobile ? "Notes" : "Quick notes")),
    target: (page) => heading(page, "Quick notes"),
  },
  {
    name: "bookmarks",
    walk: async ({ page, mobile, click }) => {
      await click(primary(page, mobile ? "Notes" : "Quick notes"));
      await click(
        page
          .getByRole("main")
          .getByRole("link", { name: "Bookmarks", exact: true }),
      );
    },
    target: (page) => heading(page, "Bookmarks"),
  },
  {
    name: "settings",
    walk: async ({ page, mobile, click }) => {
      if (mobile) {
        await click(primary(page, "Profile"));
        await click(
          profileHub(page).getByRole("link", { name: "Settings", exact: true }),
        );
      } else {
        await click(
          page
            .locator(".sidebar-tools")
            .getByRole("link", { name: "Settings", exact: true }),
        );
      }
    },
    target: (page) => heading(page, "Settings"),
  },
];

/** Walks one case from Home and returns the number of clicks it took. */
export async function measure(
  page: Page,
  clickCase: ClickCase,
  mobile: boolean,
) {
  await page.goto("/");
  // Home is ready once the path offers the current lesson.
  await expect(currentLesson(page)).toBeVisible();
  const counter = new ClickCounter();
  await clickCase.walk({
    page,
    mobile,
    click: (target) => counter.click(target),
  });
  await expect(clickCase.target(page)).toBeVisible();
  return counter.count;
}
