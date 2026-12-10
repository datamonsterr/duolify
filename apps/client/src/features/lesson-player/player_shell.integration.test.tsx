import { afterEach, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LessonPlayer } from "./LessonPlayer";
import { playerManifest, playerHTML } from "../../mocks/player";
import { configureAnalytics } from "../../lib/analytics";
import { api } from "../../lib/api";
import { session } from "../accounts/session";

vi.mock("posthog-js/dist/module.no-external", () => ({
  default: {
    capture: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
  },
}));
afterEach(() => {
  vi.restoreAllMocks();
  configureAnalytics(null);
  sessionStorage.clear();
  localStorage.clear();
});

async function mount({ direct = false } = {}) {
  const owner = "a1111111-1111-4111-8111-111111111111";
  vi.spyOn(session, "current").mockReturnValue({
    id: owner,
    display_name: "",
    locale: "en",
    time_zone: "UTC",
    background: "",
    analytics_opt_out: true,
  });
  vi.spyOn(session, "request").mockImplementation(
    async (path, method, body) => {
      if (path.endsWith("/manifest")) return playerManifest() as never;
      if (path.includes("/slides/"))
        return { html: playerHTML, assets: [] } as never;
      return (method === "PUT" ? body : null) as never;
    },
  );
  const client = new QueryClient();
  // The courses list is already cached when a learner opens a lesson from the path.
  if (!direct) {
    vi.spyOn(api, "course").mockRejectedValue(new TypeError("offline"));
    client.setQueryData(
      ["courses", owner],
      [{ id: "astronomy", title: "Astronomy basics" }],
    );
  }
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <LessonPlayer /> }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByTitle("Slide 1");
  return view;
}

it("shows a focused shell: real breadcrumb, progress, labelled tools and a sticky footer primary", async () => {
  const { container } = await mount();
  expect(screen.queryByText("Course · Lesson")).toBeNull();
  expect(screen.getByText("Astronomy basics")).toBeTruthy();
  expect(screen.getByRole("link", { name: "Exit lesson" })).toBeTruthy();
  expect(
    screen.getByRole("progressbar", { name: "Lesson slides" }),
  ).toBeTruthy();
  const audio = screen.getByRole("group", { name: "Audio controls" });
  for (const name of ["Replay slide", "Mute narration"])
    expect(within(audio).getByRole("button", { name })).toBeTruthy();
  expect(
    within(audio).getByRole("button", { name: "Replay slide" }).title,
  ).toBe("Replay slide");
  expect(
    within(audio).getByRole("button", { name: /^(Play|Pause)$/ }),
  ).toBeTruthy();
  const tools = screen.getByRole("group", { name: "Lesson tools" });
  for (const label of [
    "Captions",
    "Transcript",
    "Bookmark",
    "Ask tutor",
    "Quick note",
  ])
    expect(within(tools).getByText(label)).toBeTruthy();
  const footer = container.querySelector(".player-footer") as HTMLElement;
  expect(within(footer).getByRole("button", { name: "Next" })).toBeTruthy();
  expect(within(footer).getByRole("button", { name: /Previous/ })).toBeTruthy();
});

it("loads course context for a direct lesson link without a cached course list", async () => {
  vi.spyOn(api, "course").mockResolvedValue({
    id: "astronomy",
    title: "Astronomy basics",
    description: "",
    units: [
      {
        title: "Light and sky",
        lessons: [{ id: "sky", title: "The sky", state: "current" }],
      },
    ],
  });
  await mount({ direct: true });
  expect(
    await screen.findByText("Astronomy basics · Light and sky"),
  ).toBeTruthy();
  expect(
    screen.getByRole("heading", { name: playerManifest().title }),
  ).toBeTruthy();
});

it("opening a sheet pauses playback and the footer stops navigation while it is open", async () => {
  const { container } = await mount();
  fireEvent.click(
    within(screen.getByRole("group", { name: "Lesson tools" })).getByRole(
      "button",
      { name: "Transcript" },
    ),
  );
  await act(async () => {});
  expect(screen.getByRole("region", { name: "Transcript" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Play" })).toBeTruthy();
  const footer = container.querySelector(".player-footer") as HTMLElement;
  expect(
    (within(footer).getByRole("button", { name: "Next" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
});

it("the last slide swaps Next for Take lesson test in the footer, and Previous goes back", async () => {
  const { container } = await mount();
  const footer = () => container.querySelector(".player-footer") as HTMLElement;
  const total = playerManifest().slides.length;
  for (let i = 1; i < total; i++)
    fireEvent.click(within(footer()).getByRole("button", { name: "Next" }));
  await screen.findByText(`Slide ${total} of ${total}`);
  expect(
    within(footer()).getByRole("link", { name: "Take lesson test" }),
  ).toBeTruthy();
  expect(within(footer()).queryByRole("button", { name: "Next" })).toBeNull();
  fireEvent.click(within(footer()).getByRole("button", { name: /Previous/ }));
  await screen.findByText(`Slide ${total - 1} of ${total}`);
  expect(within(footer()).getByRole("button", { name: "Next" })).toBeTruthy();
});
