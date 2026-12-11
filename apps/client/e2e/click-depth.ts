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
  /** A setting: the fields the walk must send to the settings endpoint. */
  saves?: Record<string, unknown>;
  /** Server settings this case starts from. */
  settings?: Record<string, unknown>;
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

/** Home to Settings: the sidebar gear on desktop, Profile then its hub on a phone. */
async function openSettings({ page, mobile, click }: ClickContext) {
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
}
/** A section: a tab on desktop (Account is already open), a list row on a phone. */
async function openSection(context: ClickContext, name: string) {
  await openSettings(context);
  if (!context.mobile && name === "Account") return;
  await context.click(
    context.page
      .getByRole("navigation", { name: "Settings", exact: true })
      .getByRole("link", { name, exact: true }),
  );
}
const radio = (page: Page, group: string, name: string) =>
  page
    .getByRole("radiogroup", { name: group, exact: true })
    .getByRole("radio", { name, exact: true });
const checkbox = (page: Page, name: string) =>
  page.getByRole("main").getByRole("checkbox", { name, exact: true });
const saved = (page: Page) =>
  page.getByRole("main").getByText("Saved", { exact: true });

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
    walk: openSettings,
    target: (page) => heading(page, "Settings"),
  },
  {
    name: "theme",
    walk: async (context) => {
      await openSection(context, "Appearance");
      await context.click(radio(context.page, "Appearance", "Dark"));
    },
    saves: { appearance: "dark" },
    target: saved,
  },
  {
    name: "language",
    walk: async (context) => {
      const { page, mobile, click } = context;
      if (mobile) {
        await openSection(context, "Learning");
        await click(radio(page, "Language", "العربية"));
      } else {
        await click(
          page
            .locator(".sidebar-tools")
            .getByRole("button", { name: "Language", exact: true }),
        );
        await click(page.getByRole("menuitemradio", { name: "العربية" }));
      }
    },
    saves: { locale: "ar" },
    target: (page) => page.locator('html[dir="rtl"]'),
  },
  {
    name: "daily goal",
    walk: async (context) => {
      await openSection(context, "Learning");
      await context.click(radio(context.page, "Daily minutes", "10"));
    },
    saves: { daily_minutes: 10 },
    target: saved,
  },
  {
    name: "reminders",
    walk: async (context) => {
      await openSection(context, "Notifications");
      await context.click(checkbox(context.page, "Reminders"));
    },
    saves: { reminder_enabled: true },
    target: saved,
  },
  {
    name: "narration",
    walk: async (context) => {
      await openSection(context, "Learning");
      await context.click(checkbox(context.page, "Narration"));
    },
    saves: { narration: false },
    target: saved,
  },
  {
    name: "analytics consent",
    walk: async (context) => {
      await openSection(context, "Privacy & data");
      await context.click(checkbox(context.page, "Analytics"));
    },
    settings: { analytics_opt_out: false },
    saves: { analytics_opt_out: true },
    target: saved,
  },
  {
    name: "sessions",
    walk: async (context) => {
      await openSection(context, "Account");
      await context.click(
        context.page
          .getByRole("main")
          .getByRole("link", { name: "Manage sessions", exact: true }),
      );
    },
    target: (page) => heading(page, "Sessions"),
  },
  {
    name: "data export",
    walk: (context) => openSection(context, "Privacy & data"),
    target: (page) =>
      page.getByRole("button", { name: "Export data", exact: true }),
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
  const sent: unknown[] = [];
  page.on("request", (request) => {
    if (
      request.method() !== "GET" &&
      new URL(request.url()).pathname === "/v1/me/settings"
    )
      sent.push(request.postDataJSON()?.fields);
  });
  await clickCase.walk({
    page,
    mobile,
    click: (target) => counter.click(target),
  });
  if (clickCase.saves)
    await expect.poll(() => sent).toContainEqual(clickCase.saves);
  await expect(clickCase.target(page).first()).toBeVisible();
  return counter.count;
}
