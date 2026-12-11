import { readFileSync } from "node:fs";
import { expect, it, vi, afterEach } from "vitest";
import {
  navigation,
  currentDestination,
  screenForPath,
  navigationDestinations,
  navigationSurfaces,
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

it("keeps exactly five primary destinations, in order", () => {
  expect(navigation.map((d) => [d.id, d.to])).toEqual([
    ["learn", "/"],
    ["courses", "/courses"],
    ["friends", "/friends"],
    ["notes", "/notes"],
    ["profile", "/profile"],
  ]);
});

it.each([
  ["/", "learn"],
  ["/course/astronomy", "learn"],
  ["/courses", "courses"],
  ["/courses/create", "courses"],
  ["/marketplace", "courses"],
  ["/marketplace/course-1", "courses"],
  ["/friends", "friends"],
  ["/leagues", "friends"],
  ["/notes", "notes"],
  ["/notes/n_42", "notes"],
  ["/bookmarks", "notes"],
  ["/profile", "profile"],
  ["/profile/setup", "profile"],
  ["/credits", "profile"],
  ["/credits/billing", "profile"],
  ["/settings", "profile"],
  ["/settings/sessions", "profile"],
  ["/settings/characters", "profile"],
  ["/moderation/notices", "profile"],
  ["/moderation", undefined],
  ["/notes-other", undefined],
  ["/streak", undefined],
])("marks the parent destination of %s as current", (path, parent) => {
  expect(currentDestination(path)).toBe(parent);
});

it.each([
  ["/", "learn"],
  ["/courses", "courses"],
  ["/courses/create", "course_create"],
  ["/friends", "friends"],
  ["/leagues", "leagues"],
  ["/notes", "notes"],
  ["/bookmarks", "bookmarks"],
  ["/credits", "credits"],
  ["/credits/billing", "credits"],
  ["/profile", "profile"],
  ["/settings", "settings"],
  ["/settings/sessions", "settings"],
  ["/streak", "streak"],
  ["/lesson/private-topic/test", "lesson_test"],
  ["/marketplace", "not_found"],
  ["/private-unknown", "not_found"],
])("tracks %s as its own screen", (path, screenId) => {
  expect(screenForPath(path)).toBe(screenId);
});

it("keeps the navigation catalogue to closed destination and surface enums", () => {
  expect(navigationDestinations).toEqual([
    "learn",
    "courses",
    "friends",
    "leagues",
    "notes",
    "bookmarks",
    "credits",
    "profile",
    "settings",
    "streak",
    "marketplace",
    "moderation_notices",
  ]);
  expect(navigationSurfaces).toEqual([
    "sidebar",
    "bottom_tabs",
    "header",
    "profile_hub",
    "sub_nav",
    "shortcut",
  ]);
});

it("delivers only catalogue enums/common properties and suppresses invalid identity, opt-out and transport failure", () => {
  const context = {
    learnerId: "c94d6abe-40d0-4d5a-8eb8-9e53c4fb9856",
    enabled: true,
    platform: "desktop" as const,
    appVersion: "test",
  };
  trackNavigation("courses", "sidebar");
  expect(posthog.capture).not.toHaveBeenCalled();
  configureUiAnalytics({ ...context, learnerId: "person@example.com" });
  trackScreen("courses");
  expect(posthog.capture).not.toHaveBeenCalled();
  configureUiAnalytics(context);
  trackNavigation("courses", "sidebar");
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
        surface: "sidebar",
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
  trackNavigation("private topic" as "courses", "sidebar");
  trackNavigation("courses", "private surface" as "sidebar");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  configureUiAnalytics({ ...context, enabled: false });
  trackScreen("courses");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  configureUiAnalytics(context);
  posthog.has_opted_out_capturing.mockReturnValueOnce(true);
  trackNavigation("courses", "sidebar");
  expect(posthog.capture).toHaveBeenCalledTimes(2);
  posthog.capture.mockImplementationOnce(() => {
    throw Error("offline");
  });
  expect(() => trackNavigation("settings", "profile_hub")).not.toThrow();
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
