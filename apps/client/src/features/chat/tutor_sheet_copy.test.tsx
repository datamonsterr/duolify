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
const roster: PersonaRoster = {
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
};
function service(): TutorService {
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

// UUIDs, internal persona labels and version ids must never reach the Learner.
const internal =
  /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|provisional|\bv\d+\b|version[ _-]?id|character_version/i;

it("the Ask tutor sheet shows no internal identifiers and keeps its controls", async () => {
  const svc = service();
  const { container } = render(
    <TutorChat
      courseId="c1"
      lesson={lesson}
      embedded
      service={svc}
      contextLabel="Slide 3 · Why the sky changes"
    />,
  );
  await screen.findByRole("textbox", { name: "Message" });
  await vi.waitFor(() => expect(svc.personas).toHaveBeenCalled());
  expect(container.textContent).not.toMatch(internal);
  // Slide context chip, reply length as one segmented group, send as an icon button.
  expect(screen.getByText("Slide 3 · Why the sky changes")).toBeTruthy();
  const group = screen.getByRole("group", { name: "Reply length" });
  expect(group.querySelectorAll("input[type=radio]")).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Send" }).textContent).toBe("");
  // No bare glyph stands in for an icon.
  expect(container.textContent).not.toMatch(/[➤×■⋯]|🎤/);
});
