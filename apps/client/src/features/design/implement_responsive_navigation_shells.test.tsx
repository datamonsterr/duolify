import { readFileSync } from "node:fs";
import { expect, it, vi, afterEach } from "vitest";
import {
  accountNavigation,
  learningNavigation,
  navigation,
  mobileTabs,
  moreDestinations,
  currentDestination,
  screenForPath,
} from "../shell/navigation";
import {
  configureUiAnalytics,
  trackNavigation,
  trackScreen,
} from "../../lib/analytics";

const posthog = vi.hoisted(() => ({
  capture: vi.fn(),
  has_opted_out_capturing: vi.fn(() => false),
  init: vi.fn(),
}));
vi.mock("posthog-js/dist/module.no-external", () => ({ default: posthog }));
afterEach(() => {
  configureUiAnalytics(null);
  vi.clearAllMocks();
});

it("maps the same destination set and marks descendant pages without matching unrelated prefixes", () => {
  expect(
    new Set(
      [...mobileTabs.filter((d) => d.id !== "more"), ...moreDestinations].map(
        (d) => d.id,
      ),
    ),
  ).toEqual(new Set(navigation.map((d) => d.id)));
  expect(currentDestination("/notes/n_42")).toBe("notes");
  expect(currentDestination("/course/astronomy")).toBe("learn");
  expect(currentDestination("/credits/shop", true)).toBe("more");
  // Phone: Marketplace and Moderation notices live under More, so the More tab is current there.
  expect(currentDestination("/marketplace", true)).toBe("more");
  expect(currentDestination("/marketplace/course-1", true)).toBe("more");
  expect(currentDestination("/moderation/notices", true)).toBe("more");
  expect(currentDestination("/marketplace")).toBeUndefined();
  expect(currentDestination("/courses/new")).toBe("courses");
  expect(currentDestination("/notes-other")).toBeUndefined();
  expect(screenForPath("/lesson/private-topic/test")).toBe("lesson_test");
  expect(screenForPath("/private-unknown")).toBe("not_found");
});

it("lists every IA destination in the sidebar in canvas order", () => {
  const ids = (list: readonly { id: string }[]) => list.map((d) => d.id);
  expect(ids(learningNavigation)).toEqual([
    "learn",
    "courses",
    "friends",
    "leagues",
    "notes",
    "bookmarks",
  ]);
  expect(ids(accountNavigation)).toEqual(["credits", "profile", "settings"]);
  expect(
    new Set([...ids(learningNavigation), ...ids(accountNavigation)]),
  ).toEqual(new Set(ids(navigation)));
  // Phone: five tabs, and More carries only what the tabs leave out.
  expect(ids(mobileTabs)).toEqual([
    "learn",
    "courses",
    "friends",
    "notes",
    "more",
  ]);
  expect(ids(moreDestinations)).toEqual([
    "leagues",
    "bookmarks",
    "credits",
    "profile",
    "settings",
  ]);
});

it("delivers only catalogue enums/common properties and suppresses invalid identity, opt-out and transport failure", () => {
  const context = {
    learnerId: "c94d6abe-40d0-4d5a-8eb8-9e53c4fb9856",
    enabled: true,
    platform: "desktop" as const,
    appVersion: "test",
  };
  trackNavigation("courses");
  expect(posthog.capture).not.toHaveBeenCalled();
  configureUiAnalytics({ ...context, learnerId: "person@example.com" });
  trackScreen("courses");
  expect(posthog.capture).not.toHaveBeenCalled();
  configureUiAnalytics(context);
  trackNavigation("courses");
  trackScreen("lesson_test");
  expect(posthog.capture.mock.calls).toEqual([
    [
      "ui_navigation_selected",
      {
        distinct_id: context.learnerId,
        platform: "desktop",
        app_version: "test",
        source: "client",
        destination: "courses",
      },
    ],
    [
      "ui_screen_viewed",
      {
        distinct_id: context.learnerId,
        platform: "desktop",
        app_version: "test",
        source: "client",
        screen_id: "lesson_test",
      },
    ],
  ]);
  // Runtime callers cannot smuggle free text through a type assertion.
  trackScreen("private search" as "courses");
  trackNavigation("private topic" as "courses");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  configureUiAnalytics({ ...context, enabled: false });
  trackScreen("courses");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  configureUiAnalytics(context);
  posthog.has_opted_out_capturing.mockReturnValueOnce(true);
  trackNavigation("courses");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  posthog.capture.mockImplementationOnce(() => {
    throw Error("offline");
  });
  expect(() => trackNavigation("more")).not.toThrow();
});

it("keeps documented breakpoint, dynamic tab reservation, safe-area and instant-motion contracts", () => {
  const css = readFileSync("src/features/shell/shell.css", "utf8");
  expect(css).toContain("48rem");
  expect(css).toContain("env(safe-area-inset-bottom)");
  expect(css).toContain("grid-template-rows: auto minmax(0, 1fr) auto");
  expect(css).toContain("scroll-behavior: auto");
});

it("shows the support rail from 75rem and the header stats below it, once", () => {
  const css = readFileSync("src/features/shell/shell.css", "utf8");
  const shell = readFileSync("src/features/shell/AppShell.tsx", "utf8");
  expect(css).toContain("var(--size-rail)");
  expect(css).not.toContain("credit-shortcut");
  expect(
    readFileSync("src/features/shell/useAdaptiveLayout.ts", "utf8"),
  ).toContain("75rem");
  // One stats home per viewport: the rail replaces the header, never joins it.
  expect(shell).toMatch(/rail\s*\?\s*\(?\s*<SupportRail/);
  expect(shell).not.toContain("SidebarStats");
});
