import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  OutlineChat,
  type ClarifyService,
  type ProposalService,
} from "./OutlineChat";
import type { OutlineDraft } from "./outline";
import { createFormatter, loadArabic } from "../design/localization/messages";

const draft: OutlineDraft = {
  id: "draft",
  brief_revision: "brief",
  revision: 2,
  outline: [
    {
      id: "u1",
      title: "Basics",
      lessons: [{ id: "l1", title: "Variables", goal: "Name a value" }],
    },
  ],
  history: [],
  confirmed: null,
  clarifications: [],
};
const questions = [
  {
    question_id: "prior",
    text: "How much do you know about variables?",
    options: ["I already know variables", "Start from zero"],
  },
  {
    question_id: "result",
    text: "What should you do at the end?",
    options: ["Read code", "Write programs"],
  },
];
function services() {
  const proposal = {
    id: "proposal",
    draft_id: "draft",
    base_revision: 2,
    state: "delivered",
    decision: "",
    operations: [{ kind: "removed" as const, id: "l1" }],
  };
  const service: ProposalService = {
    quote: vi.fn().mockResolvedValue({
      id: "q",
      content_ceiling: 9,
      pricing_version: "fixture",
      daily_free_eligible: true,
      expires_at: new Date(Date.now() + 600000).toISOString(),
    }),
    accept: vi.fn().mockResolvedValue({}),
    generate: vi.fn().mockResolvedValue(proposal),
    get: vi.fn(),
    decide: vi.fn(),
  };
  const clarify: ClarifyService = {
    answer: vi.fn().mockResolvedValue(draft),
    skip: vi.fn().mockResolvedValue(draft),
  };
  return { service, clarify };
}

it("shows nothing when the brief settled the outline", () => {
  const { service, clarify } = services();
  render(
    <OutlineChat
      draft={draft}
      dirty={false}
      onDraft={vi.fn()}
      service={service}
      clarify={clarify}
      questions={[]}
    />,
  );
  expect(screen.queryByRole("button", { name: "Skip questions" })).toBeNull();
});

it("turns an answer into a quoted proposal and leaves the outline alone until Apply", async () => {
  const { service, clarify } = services();
  const onDraft = vi.fn();
  render(
    <OutlineChat
      draft={draft}
      dirty={false}
      onDraft={onDraft}
      service={service}
      clarify={clarify}
      questions={questions}
    />,
  );
  expect(screen.getByText(questions[0].text)).toBeTruthy();
  expect(screen.getByText(questions[1].text)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "I already know variables" }),
  );
  await screen.findByText(/up to 9 credits/i);
  expect(clarify.answer).toHaveBeenCalledWith(draft, {
    question_id: "prior",
    question: questions[0].text,
    answer: "I already know variables",
  });
  // The existing proposal path: the request is quoted, never generated without consent.
  expect(service.quote).toHaveBeenCalledWith(
    draft,
    `${questions[0].text} I already know variables`,
  );
  expect(service.generate).not.toHaveBeenCalled();
  expect(onDraft).not.toHaveBeenCalled();
  // The answered question is gone; the other one stays.
  expect(screen.queryByText(questions[0].text)).toBeNull();
  expect(screen.getByText(questions[1].text)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Confirm.*suggest change/ }),
  );
  await screen.findByText("Removed", { exact: true });
  expect(service.accept).toHaveBeenCalledWith("q");
  expect(onDraft).not.toHaveBeenCalled();
});

it("skips every question without a paid call or a proposal", async () => {
  const { service, clarify } = services();
  render(
    <OutlineChat
      draft={draft}
      dirty={false}
      onDraft={vi.fn()}
      service={service}
      clarify={clarify}
      questions={questions}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Skip questions" }));
  await waitFor(() => expect(clarify.skip).toHaveBeenCalledTimes(2));
  expect(clarify.skip).toHaveBeenCalledWith(draft, "prior");
  expect(clarify.skip).toHaveBeenCalledWith(draft, "result");
  await waitFor(() => expect(screen.queryByText(questions[0].text)).toBeNull());
  expect(screen.queryByText(questions[1].text)).toBeNull();
  expect(service.quote).not.toHaveBeenCalled();
  expect(clarify.answer).not.toHaveBeenCalled();
  // The request box still works.
  expect(screen.getByLabelText("Ask for an outline change")).toBeTruthy();
});

it("keeps the questions when an answer cannot be saved", async () => {
  const { service, clarify } = services();
  clarify.answer = vi.fn().mockRejectedValue(new Error("offline"));
  render(
    <OutlineChat
      draft={draft}
      dirty={false}
      onDraft={vi.fn()}
      service={service}
      clarify={clarify}
      questions={questions}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Start from zero" }));
  await screen.findByRole("alert");
  expect(screen.getByText(questions[0].text)).toBeTruthy();
  expect(service.quote).not.toHaveBeenCalled();
});

it("waits for manual edits to be saved before answering", () => {
  const { service, clarify } = services();
  render(
    <OutlineChat
      draft={draft}
      dirty
      onDraft={vi.fn()}
      service={service}
      clarify={clarify}
      questions={questions}
    />,
  );
  expect(
    (
      screen.getByRole("button", {
        name: "Start from zero",
      }) as HTMLButtonElement
    ).disabled,
  ).toBe(true);
});

it("has English and Arabic copy for every clarify string", async () => {
  await loadArabic();
  const ids = [
    "outline.clarify.title",
    "outline.clarify.help",
    "outline.clarify.skip",
    "outline.clarify.error",
  ] as const;
  const en = createFormatter("en");
  const ar = createFormatter("ar");
  for (const id of ids) {
    expect(en.t(id).length).toBeGreaterThan(3);
    expect(ar.t(id)).not.toBe(en.t(id));
  }
});
