import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { Settings } from "./Settings";
import { emptySettings, profileApi } from "./learner-context";

vi.mock("./learner-context", async (load) => {
  const actual = await load<typeof import("./learner-context")>();
  return {
    ...actual,
    profileApi: {
      ...actual.profileApi,
      readSettings: vi.fn(),
      saveSettings: vi.fn(),
    },
  };
});
beforeEach(() => {
  vi.mocked(profileApi.readSettings).mockResolvedValue({
    ...emptySettings(),
    learner_id: "11111111-1111-4111-8111-111111111111",
  });
});

it("links the seven sections as tabs and opens Account first", async () => {
  render(<Settings />);
  const tabs = await screen.findByRole("navigation", { name: "Settings" });
  expect(
    within(tabs)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]),
  ).toEqual([
    ["Account", "/settings/account"],
    ["Learning", "/settings/learning"],
    ["Appearance", "/settings/appearance"],
    ["Notifications", "/settings/notifications"],
    ["Privacy & data", "/settings/privacy"],
    ["Plan & billing", "/settings/billing"],
    ["About", "/settings/about"],
  ]);
  expect(within(tabs).getByRole("link", { name: "Account" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("link", { name: "Manage sessions" })).toBeVisible();
});

it("shows only the open section", async () => {
  render(<Settings section="appearance" />);
  expect(await screen.findByLabelText("Reduce motion")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "Reset preferences" }),
  ).toBeVisible();
  expect(screen.queryByLabelText("Analytics")).toBeNull();
  expect(screen.queryByRole("link", { name: "Profile" })).toBeNull();
});
