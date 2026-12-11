import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { http, HttpResponse } from "msw";
import { afterEach, expect, it, vi } from "vitest";
import { server } from "../../test/setup";
import { Courses } from "./Courses";

afterEach(() => vi.unstubAllGlobals());

function setLayout(mobile: boolean) {
  vi.stubGlobal("matchMedia", () => ({
    matches: mobile,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

it("keeps the course collections in a tablist and search accessible", async () => {
  setLayout(true);
  server.use(
    http.get("*/courses", () => HttpResponse.json([])),
    http.get("*/v1/me/credits", () => HttpResponse.json({})),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Courses />
    </QueryClientProvider>,
  );
  expect(within(screen.getByRole("tablist")).getAllByRole("tab")).toHaveLength(
    2,
  );
  const search = screen.getByRole("searchbox", { name: "Search courses" });
  expect(search).toHaveAttribute("placeholder", "Search courses");
  expect(search.closest("label")).toBeNull();
  expect(
    await screen.findByRole("heading", {
      name: "What would you like to keep learning?",
    }),
  ).toBeVisible();
});

it("puts refresh in the desktop header overflow", async () => {
  setLayout(false);
  server.use(
    http.get("*/courses", () => HttpResponse.json([])),
    http.get("*/v1/me/credits", () => HttpResponse.json({})),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Courses />
    </QueryClientProvider>,
  );
  const header = screen
    .getByRole("heading", { name: "Courses", level: 1 })
    .closest("header")!;
  await screen.findByRole("heading", {
    name: "What would you like to keep learning?",
  });
  fireEvent.click(within(header).getByRole("button", { name: "More" }));
  expect(
    within(header).getByRole("menuitem", { name: "Refresh courses" }),
  ).toBeEnabled();
  // Streak and credits live in the shell header.
  expect(within(header).queryByRole("link", { name: /Credits/ })).toBeNull();
  expect(within(header).queryByRole("link", { name: /streak/i })).toBeNull();
});
