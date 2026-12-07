import { render, screen, within } from "@testing-library/react";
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

it("groups the actions in one named toolbar and labels search for screen readers only", async () => {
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
  const toolbar = screen.getByRole("toolbar", { name: "Courses" });
  expect(within(toolbar).getAllByRole("tab")).toHaveLength(2);
  expect(
    within(toolbar).getByRole("button", { name: "Refresh courses" }),
  ).toBeInTheDocument();
  // Streak and credits live in the shell header, never as a second pill here.
  expect(within(toolbar).queryByRole("link", { name: /Credits/ })).toBeNull();
  expect(within(toolbar).queryByRole("link", { name: /streak/i })).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Search courses" });
  expect(search).toHaveAttribute("placeholder", "Search courses");
  expect(search.closest("label")).toBeNull();
  expect(
    await screen.findByRole("heading", {
      name: "What would you like to keep learning?",
    }),
  ).toBeVisible();
});

it("never shows streak and credits chips in the toolbar on desktop", async () => {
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
  const toolbar = screen.getByRole("toolbar", { name: "Courses" });
  expect(
    within(toolbar).getByRole("button", { name: "Refresh courses" }),
  ).toBeInTheDocument();
  expect(within(toolbar).queryByRole("link", { name: /Credits/ })).toBeNull();
  expect(within(toolbar).queryByRole("link", { name: /streak/i })).toBeNull();
});
