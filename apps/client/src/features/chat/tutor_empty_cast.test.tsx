import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { TutorChat } from "./TutorChat";
import type { PersonaRoster, TutorService } from "./tutor";

const lesson = {
  lesson_id: "7d4b3c0e-8f0a-4a8e-9a53-0c1f6d9c2a11",
  slide_index: 2,
};
const wallet = {
  available: 152,
  daily_free: {
    available: 28,
    granted: 30,
    resets_at: "2030-01-02T00:00:00Z",
    timezone: "UTC",
  },
  purchased: 124,
  subscription: 0,
  reserved: 0,
  recent_activity: [],
};
function service(roster: PersonaRoster): TutorService {
  return {
    wallet: vi.fn().mockResolvedValue(wallet),
    thread: vi.fn().mockResolvedValue({ thread: null, messages: [] }),
    quote: vi.fn(),
    accept: vi.fn(),
    send: vi.fn(),
    remove: vi.fn(),
    saveReply: vi.fn(),
    stop: vi.fn(),
    turn: vi.fn().mockResolvedValue(null),
    personas: vi.fn().mockResolvedValue(roster),
  } as unknown as TutorService;
}
beforeEach(() => sessionStorage.clear());

it("B-TUTOR: an empty cast renders no persona chip and keeps Buo as the avatar", async () => {
  const svc = service({
    cast_source: "course",
    cast_version: 1,
    default_speaker: "guide",
    tutors: [],
  });
  const { container } = render(
    <TutorChat courseId="c1" lesson={lesson} embedded service={svc} />,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await vi.waitFor(() => expect(svc.personas).toHaveBeenCalled());
  expect(screen.queryByRole("button", { name: /^Tutor:/ })).toBeNull();
  expect(screen.queryByText(/^Tutor:/)).toBeNull();
  expect(container.querySelector(".m-avatar")).not.toBeNull();
});

it("a default guide the learner never chose shows no persona chip", async () => {
  const svc = service({
    cast_source: "default",
    cast_version: 1,
    default_speaker: "guide",
    tutors: [
      {
        speaker_key: "guide",
        role: "guide",
        name: "Provisional Glint",
        character_version: 1,
        available: true,
      },
    ],
  });
  render(<TutorChat courseId="c1" lesson={lesson} embedded service={svc} />);
  await screen.findByRole("textbox", { name: "Message" });
  await vi.waitFor(() => expect(svc.personas).toHaveBeenCalled());
  expect(screen.queryByText(/Provisional Glint/)).toBeNull();
});
