import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { AccountProfile } from "../features/accounts/AccountProfile";
import { emptyContext, profileApi } from "../features/accounts/learner-context";
import { session } from "../features/accounts/session";
import { FriendsPage } from "../features/social/FriendsPage";

vi.mock("../features/accounts/session", async (load) => {
  const actual = await load<typeof import("../features/accounts/session")>();
  return {
    ...actual,
    session: {
      ...actual.session,
      current: () => null,
      load: vi.fn(),
      request: vi.fn(),
    },
  };
});
vi.mock("../features/accounts/learner-context", async (load) => {
  const actual =
    await load<typeof import("../features/accounts/learner-context")>();
  return { ...actual, profileApi: { ...actual.profileApi, read: vi.fn() } };
});
vi.mock("../features/social/SocialIdentity", () => ({
  SocialIdentity: () => null,
}));
vi.mock("../lib/api", () => ({ api: { courses: async () => [] } }));

it("describes each friend action with that pair's status and keeps missing data private", async () => {
  const person = (name: string) => ({
    id: name,
    username: name.toLowerCase(),
    display_name: name,
    avatar: { initial: name[0] },
    since: "2026-11-01T00:00:00Z",
  });
  const day = {
    local_date: "2026-12-09",
    time_zone: "UTC",
    done: true,
    protected: false,
  };
  vi.mocked(session.request).mockImplementation(async (path: string) => {
    if (path === "/v1/social/friends")
      return {
        friends: [
          {
            ...person("Mina"),
            friend_streak: {
              state: "both_done",
              days: 5,
              longest: 5,
              you: day,
              friend: day,
            },
          },
          {
            ...person("Khoa"),
            friend_streak: {
              state: "waiting_you",
              days: 2,
              longest: 2,
              you: { ...day, done: false },
              friend: day,
            },
          },
          person("Sam"),
        ],
      };
    if (path.startsWith("/v1/me/guided-drafts"))
      throw Object.assign(new Error("No saved draft"), { status: 404 });
    if (path === "/v1/social/friend-requests")
      return { incoming: [], outgoing: [] };
    return {};
  });
  render(<FriendsPage />);
  const list = await screen.findByRole("list", { name: "Your friends" });
  expect(
    within(list).getByRole("button", { name: "Open Mina" }),
  ).toHaveAccessibleDescription(/5 days.*Both done today/);
  expect(
    within(list).getByRole("button", { name: "Open Khoa" }),
  ).toHaveAccessibleDescription(/2 days.*You: pending.*Khoa: done/);
  expect(
    within(list).getByRole("button", { name: "Open Sam" }),
  ).not.toHaveAccessibleDescription();
});

it("mounts profile chat only when Update by chat opens a modal sheet", async () => {
  vi.mocked(session.load).mockResolvedValue({
    id: "ana",
    display_name: "Ana",
    locale: "en",
    time_zone: "UTC",
    background: "",
    analytics_opt_out: true,
  });
  vi.mocked(profileApi.read).mockResolvedValue({
    ...emptyContext(),
    learner_id: "ana",
    goal: "Read the sky",
    level: "beginner",
    daily_minutes: 10,
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AccountProfile />
    </QueryClientProvider>,
  );
  const trigger = await screen.findByRole("button", { name: "Update by chat" });
  expect(screen.queryByRole("region", { name: /transcript/i })).toBeNull();
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = screen.getByRole("dialog", { name: "Update profile by chat" });
  expect(dialog).toHaveAttribute("aria-modal", "true");
  expect(
    await within(dialog).findByRole("region", { name: "Live summary" }),
  ).toBeVisible();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).toHaveFocus();
});
