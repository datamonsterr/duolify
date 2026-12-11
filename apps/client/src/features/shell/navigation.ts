/** The five primary destinations: the sidebar and the phone tabs show the same list. */
export const navigation = [
  { id: "learn", to: "/", icon: "home" },
  { id: "courses", to: "/courses", icon: "courses" },
  { id: "friends", to: "/friends", icon: "friends" },
  { id: "notes", to: "/notes", icon: "note" },
  { id: "profile", to: "/profile", icon: "profile" },
] as const;
export type PrimaryDestination = (typeof navigation)[number]["id"];
/** Everything `ui_navigation_selected` may name (closed enum). */
export const navigationDestinations = [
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
] as const;
export type Destination = (typeof navigationDestinations)[number];
/** Where a navigation was chosen (closed enum). */
export const navigationSurfaces = [
  "sidebar",
  "bottom_tabs",
  "header",
  "profile_hub",
  "sub_nav",
  "shortcut",
] as const;
export type NavigationSurface = (typeof navigationSurfaces)[number];
export const screenIds = [
  "learn",
  "courses",
  "course_create",
  "friends",
  "leagues",
  "notes",
  "bookmarks",
  "credits",
  "profile",
  "settings",
  "streak",
  "learning_analytics",
  "lesson",
  "lesson_test",
  "review",
  "not_found",
] as const;
export type ScreenId = (typeof screenIds)[number];
const at = (path: string, base: string) =>
  path === base || path.startsWith(`${base}/`);
/** Secondary routes mark the destination they are reached from. */
const sections: Record<PrimaryDestination, readonly string[]> = {
  learn: ["/course"],
  courses: ["/courses", "/marketplace"],
  friends: ["/friends", "/leagues"],
  notes: ["/notes", "/bookmarks"],
  profile: ["/profile", "/credits", "/settings", "/moderation/notices"],
};
export function currentDestination(
  path: string,
): PrimaryDestination | undefined {
  if (path === "/") return "learn";
  return navigation.find(({ id }) =>
    sections[id].some((base) => at(path, base)),
  )?.id;
}
/** Screen tracking stays per page, also for pages that share a destination. */
const screens: readonly (readonly [string, ScreenId])[] = [
  ["/course", "learn"],
  ["/courses", "courses"],
  ["/friends", "friends"],
  ["/leagues", "leagues"],
  ["/notes", "notes"],
  ["/bookmarks", "bookmarks"],
  ["/credits", "credits"],
  ["/profile", "profile"],
  ["/settings", "settings"],
];
export function screenForPath(path: string): ScreenId {
  if (/^\/lesson\/[^/]+\/test\/?$/.test(path)) return "lesson_test";
  if (/^\/lesson\/[^/]+\/?$/.test(path)) return "lesson";
  if (path === "/") return "learn";
  if (path === "/review") return "review";
  if (path === "/courses/create") return "course_create";
  if (path === "/streak") return "streak";
  if (path === "/analytics") return "learning_analytics";
  return screens.find(([base]) => at(path, base))?.[1] ?? "not_found";
}
