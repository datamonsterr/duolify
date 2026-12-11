import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { server } from "./setup";
import { AppShell, MorePage } from "../features/shell/AppShell";
import { credentialStore, session } from "../features/accounts/session";

vi.mock("../lib/features", async (original) => ({
  ...(await original<typeof import("../lib/features")>()),
  useMarketplaceEnabled: () => true,
}));

vi.mock("../features/sharing/moderation", async (original) => ({
  ...(await original<typeof import("../features/sharing/moderation")>()),
  useModerationNotices: () => [{ id: "n1", can_appeal: false }],
}));

type Layout = "phone" | "tablet" | "desktop";
/** matchMedia keyed by query, so phone, tablet and desktop differ the way the CSS breakpoints do. */
function layout(kind: Layout) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("< 48rem")
      ? kind === "phone"
      : query.includes(">= 75rem")
        ? kind === "desktop"
        : false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}
const course = (id: string, title: string) => ({
  id,
  title,
  description: "",
  progress: { lessons_total: 4, lessons_done: 1 },
});
function courses(list: ReturnType<typeof course>[]) {
  server.use(
    http.get("*/courses", () =>
      HttpResponse.json({ courses: list, active_course_id: list[0]?.id }),
    ),
  );
}
function mount(path: string, client = new QueryClient()) {
  const root = createRootRoute({ component: AppShell });
  const page = (to: string, text: string) =>
    createRoute({
      getParentRoute: () => root,
      path: to,
      component: () => <h1>{text}</h1>,
    });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/", "Learn"),
      page("/courses", "All courses"),
      page("/course/$id", "A course"),
      createRoute({
        getParentRoute: () => root,
        path: "/more",
        component: MorePage,
      }),
      page("/marketplace", "Marketplace page"),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => localStorage.clear());
afterEach(async () => {
  await credentialStore.write(null);
  session.clear();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.input;
});

it("styles the sidebar nav by class, not by its translated aria-label", async () => {
  layout("desktop");
  courses([]);
  mount("/courses");
  const nav = await screen.findByRole("navigation", { name: "Main" });
  expect(nav).toHaveClass("sidebar-nav");
  expect(await screen.findByRole("button", { name: "Language" })).toBeVisible();
});

it("keeps the course switcher on the course in the route when moving between two courses", async () => {
  layout("tablet");
  courses([course("a1", "Astronomy"), course("b2", "Baking")]);
  const router = mount("/course/a1");
  expect(
    await screen.findByRole("link", { name: /Astronomy, / }),
  ).toBeVisible();
  router.history.push("/course/b2");
  expect(await screen.findByRole("link", { name: /Baking, / })).toBeVisible();
  expect(screen.queryByRole("link", { name: /Astronomy, / })).toBeNull();
  router.history.push("/course/a1");
  expect(
    await screen.findByRole("link", { name: /Astronomy, / }),
  ).toBeVisible();
});

it("uses a filled course tile in the phone switcher, not a bare star", async () => {
  layout("phone");
  courses([course("a1", "Astronomy")]);
  mount("/course/a1");
  const link = await screen.findByRole("link", { name: /Astronomy, / });
  expect(link.querySelector(".course-tile")).not.toBeNull();
});

it("shows the brand once on tablet with no course, and in the header only on phone", async () => {
  courses([]);
  layout("tablet");
  mount("/courses");
  await screen.findByRole("heading", { name: "All courses" });
  expect(document.querySelectorAll("[data-brand]")).toHaveLength(1);
  expect(document.querySelector(".shell-header [data-brand]")).toBeNull();
});

it("shows the brand in the phone header, where the sidebar is hidden", async () => {
  courses([]);
  layout("phone");
  mount("/courses");
  await screen.findByRole("heading", { name: "All courses" });
  await waitFor(() =>
    expect(document.querySelector(".shell-header [data-brand]")).not.toBeNull(),
  );
});

it("lists the flagged Marketplace link in the sidebar after Courses and marks it current", async () => {
  layout("desktop");
  courses([]);
  mount("/marketplace");
  const nav = await screen.findByRole("navigation", { name: "Main" });
  const links = await waitFor(() => {
    const found = [...nav.querySelectorAll("a")].map((a) => a.textContent);
    expect(found).toContain("Marketplace");
    return found;
  });
  expect(links.indexOf("Marketplace")).toBe(links.indexOf("Courses") + 1);
  expect(nav.querySelector('a[href="/marketplace"]')).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("marks the More tab current on Marketplace, a More destination", async () => {
  layout("phone");
  courses([]);
  mount("/marketplace");
  const tabs = await screen.findByRole("navigation", { name: "Main" });
  expect(tabs.querySelector('a[href="/more"]')).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("lists the flagged Marketplace link in More as a navigation row", async () => {
  layout("phone");
  courses([]);
  mount("/more");
  const list = await screen.findByRole("navigation", {
    name: "More destinations",
  });
  const row = await waitFor(() => {
    const link = list.querySelector('a[href="/marketplace"]');
    expect(link).not.toBeNull();
    return link!;
  });
  expect(row).toHaveTextContent("Marketplace");
  expect(row.querySelector(".row-chevron")).not.toBeNull();
});

it("derives the switcher title from the route on first paint, not from the remembered course", async () => {
  layout("tablet");
  localStorage.setItem("duolify:active-course", "b2");
  const client = new QueryClient();
  client.setQueryData(
    ["courses"],
    Object.assign([course("a1", "Astronomy"), course("b2", "Baking")], {
      active_course_id: "b2",
    }),
  );
  mount("/course/a1", client);
  const firstLabel = await waitFor(() => {
    const el = document.querySelector(".course-switcher");
    expect(el).not.toBeNull();
    return el!.getAttribute("aria-label");
  });
  expect(firstLabel).toMatch(/^Astronomy,/);
});

it("shows the H1 focus ring modality: keyboard sets it, a later mouse press clears it again", async () => {
  layout("desktop");
  courses([]);
  mount("/courses");
  await screen.findByRole("heading", { name: "All courses" });
  expect(document.documentElement.dataset.input).toBeUndefined();
  fireEvent.keyDown(document.body, { key: "Tab" });
  expect(document.documentElement.dataset.input).toBe("keyboard");
  fireEvent.keyDown(document.body, { key: "Shift" });
  expect(document.documentElement.dataset.input).toBe("keyboard");
  fireEvent.pointerDown(document.body);
  expect(document.documentElement.dataset.input).toBe("pointer");
});

it("gives the Moderation notices row in More the same chevron as the other rows", async () => {
  layout("phone");
  courses([]);
  mount("/more");
  const list = await screen.findByRole("navigation", {
    name: "More destinations",
  });
  const row = await waitFor(() => {
    const link = list.querySelector('a[href="/moderation/notices"]');
    expect(link).not.toBeNull();
    return link!;
  });
  expect(row.querySelector(".row-chevron")).not.toBeNull();
});

async function readsOn(kind: Layout) {
  await credentialStore.write({
    access_token: "shell-access",
    refresh_token: "shell-refresh",
    expires_in: 900,
  });
  const hits: string[] = [];
  for (const path of [
    "/v1/gamification",
    "/v1/gamification/streak",
    "/v1/me/credits",
    "/v1/gamification/league",
  ])
    server.use(
      http.get(`*${path}`, () => {
        hits.push(path);
        return HttpResponse.json({});
      }),
    );
  layout(kind);
  courses([]);
  mount("/courses");
  await screen.findByRole("heading", { name: "All courses" });
  await waitFor(() => expect(hits).toContain("/v1/me/credits"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  return hits;
}

it("does not read daily progress or mount the goal chip on a phone", async () => {
  const hits = await readsOn("phone");
  expect(hits).not.toContain("/v1/gamification");
  expect(document.querySelector(".stat-goal")).toBeNull();
});

it("still reads daily progress for the tablet header goal chip", async () => {
  const hits = await readsOn("tablet");
  expect(hits.filter((h) => h === "/v1/gamification")).toHaveLength(1);
  expect(document.querySelector(".stat-goal")).not.toBeNull();
});
