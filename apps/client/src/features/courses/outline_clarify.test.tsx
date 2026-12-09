import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import posthog from "posthog-js/dist/module.no-external";
import { configureAnalytics } from "../../lib/analytics";
import { session } from "../accounts/session";
import { ResponsivePanel } from "../design/sheet/ResponsivePanel";
import {
  OutlineChat,
  type ClarifyService,
  type ProposalService,
} from "./OutlineChat";
import type { Clarification, OutlineDraft } from "./outline";
import { createFormatter, loadArabic } from "../design/localization/messages";

vi.mock("posthog-js/dist/module.no-external", () => ({
  default: {
    capture: vi.fn(),
    has_opted_out_capturing: () => false,
    opt_in_capturing: vi.fn(),
    opt_out_capturing: vi.fn(),
    identify: vi.fn(),
  },
}));
const learnerId = "11111111-1111-4111-8111-111111111111";
let previewId = 0;
beforeEach(() => {
  vi.clearAllMocks();
  draft.id = `draft-${++previewId}`;
  configureAnalytics({ learnerId, optedOut: false, platform: "web" });
});
afterEach(() => vi.unstubAllGlobals());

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
    answer: vi.fn((source: OutlineDraft, clarification: Clarification) =>
      Promise.resolve({
        ...source,
        clarifications: [...(source.clarifications ?? []), clarification],
      }),
    ),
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
  expect(
    screen.queryByRole("button", { name: "Skip all questions" }),
  ).toBeNull();
});

it("turns an answer into a quoted proposal and leaves the outline alone until Apply", async () => {
  const { service, clarify } = services();
  const answeredDraft: OutlineDraft = {
    ...draft,
    clarifications: [
      {
        question_id: questions[0].question_id,
        question: questions[0].text,
        answer: "I already know variables",
      },
    ],
  };
  clarify.answer = vi.fn().mockResolvedValue(answeredDraft);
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
  expect(clarify.answer).toHaveBeenCalledWith(
    draft,
    {
      question_id: "prior",
      question: questions[0].text,
      answer: "I already know variables",
    },
    questions.map((question) => question.question_id),
  );
  // The existing proposal path: the request is quoted, never generated without consent.
  expect(service.quote).toHaveBeenCalledWith(
    answeredDraft,
    `${questions[0].text} I already know variables`,
  );
  expect(service.generate).not.toHaveBeenCalled();
  await waitFor(() => expect(onDraft).toHaveBeenCalledWith(answeredDraft));
  // Focus moves to the quote summary (a status region) instead of falling to the page body.
  const quoteRegion = screen
    .getByText(/up to 9 credits/i)
    .closest("[role=status]");
  expect(quoteRegion).not.toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(quoteRegion));
  // The answered question is gone; the other one stays.
  expect(screen.queryByText(questions[0].text)).toBeNull();
  expect(screen.getByText(questions[1].text)).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Confirm.*suggest change/ }),
  );
  await screen.findByText("Removed", { exact: true });
  expect(service.accept).toHaveBeenCalledWith("q");
  expect(onDraft).toHaveBeenCalledTimes(1);
});

it("uses stored answers after OutlineChat remounts and does not quote them again", async () => {
  const { service, clarify } = services();
  const answeredDraft: OutlineDraft = {
    ...draft,
    clarifications: [
      {
        question_id: questions[0].question_id,
        question: questions[0].text,
        answer: "I already know variables",
      },
    ],
  };
  clarify.answer = vi.fn().mockResolvedValue(answeredDraft);
  const onDraft = vi.fn();
  const first = render(
    <OutlineChat
      draft={draft}
      dirty={false}
      onDraft={onDraft}
      service={service}
      clarify={clarify}
      questions={questions}
    />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: "I already know variables" }),
  );
  await screen.findByText(/up to 9 credits/i);
  await waitFor(() => expect(onDraft).toHaveBeenCalledWith(answeredDraft));
  expect(service.quote).toHaveBeenCalledTimes(1);

  first.unmount();
  render(
    <OutlineChat
      draft={answeredDraft}
      dirty={false}
      onDraft={onDraft}
      service={service}
      clarify={clarify}
      questions={questions}
    />,
  );
  expect(screen.queryByText(questions[0].text)).toBeNull();
  expect(screen.getByText(questions[1].text)).toBeTruthy();
  expect(service.quote).toHaveBeenCalledTimes(1);
});

it("skips every question without a paid call or a proposal", async () => {
  const { service, clarify } = services();
  const first = { ...draft, revision: draft.revision + 1 };
  const latest = { ...draft, revision: draft.revision + 2 };
  vi.mocked(clarify.skip)
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(latest);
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
  fireEvent.click(screen.getByRole("button", { name: "Skip all questions" }));
  await waitFor(() => expect(clarify.skip).toHaveBeenCalledTimes(2));
  expect(clarify.skip).toHaveBeenCalledWith(draft, "prior", [
    "prior",
    "result",
  ]);
  expect(clarify.skip).toHaveBeenCalledWith(first, "result", [
    "prior",
    "result",
  ]);
  await waitFor(() => expect(screen.queryByText(questions[0].text)).toBeNull());
  expect(onDraft).toHaveBeenLastCalledWith(latest);
  expect(screen.queryByText(questions[1].text)).toBeNull();
  expect(service.quote).not.toHaveBeenCalled();
  expect(clarify.answer).not.toHaveBeenCalled();
  // The request box still works, and it takes focus now the skipped questions are gone.
  expect(screen.getByLabelText("Ask for an outline change")).toBeTruthy();
  expect(document.activeElement).toBe(
    screen.getByLabelText("Ask for an outline change"),
  );
});

it("keeps a question open for retry when a later skip fails", async () => {
  const { service, clarify } = services();
  const first = { ...draft, revision: draft.revision + 1 };
  vi.mocked(clarify.skip)
    .mockResolvedValueOnce(first)
    .mockRejectedValueOnce(new Error("Offline"))
    .mockResolvedValueOnce(first);
  const onDraft = vi.fn();
  function Chat() {
    const [current, setCurrent] = useState(draft);
    return (
      <OutlineChat
        draft={current}
        dirty={false}
        onDraft={(next) => {
          onDraft(next);
          setCurrent(next);
        }}
        service={service}
        clarify={clarify}
        questions={questions}
      />
    );
  }
  render(<Chat />);
  fireEvent.click(screen.getByRole("button", { name: "Skip all questions" }));
  await screen.findByRole("alert");
  expect(onDraft).toHaveBeenLastCalledWith(first);
  expect(screen.queryByText(questions[0].text)).toBeNull();
  expect(screen.getByText(questions[1].text)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Skip all questions" }));
  await waitFor(() => expect(screen.queryByText(questions[1].text)).toBeNull());
  expect(clarify.skip).toHaveBeenCalledTimes(3);
  expect(vi.mocked(clarify.skip).mock.lastCall?.slice(0, 2)).toEqual([
    first,
    "result",
  ]);
});

it("keeps skipped questions dismissed for the browser session after remount", async () => {
  const current = vi.spyOn(session, "current").mockReturnValue({
    id: learnerId,
    display_name: "Learner",
    locale: "en",
    time_zone: "UTC",
    background: "",
    analytics_opt_out: false,
  });
  const { service, clarify } = services();
  const props = {
    draft,
    dirty: false,
    onDraft: vi.fn(),
    service,
    clarify,
    questions,
  };
  const first = render(<OutlineChat {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "Skip all questions" }));
  await waitFor(() => expect(screen.queryByText(questions[0].text)).toBeNull());
  first.unmount();
  const second = render(<OutlineChat {...props} />);
  expect(
    screen.queryByRole("button", { name: "Skip all questions" }),
  ).toBeNull();
  expect(clarify.skip).toHaveBeenCalledTimes(2);
  const regenerated = { ...questions[0], text: "Have you used loops?" };
  second.rerender(
    <OutlineChat {...props} questions={[regenerated, questions[1]]} />,
  );
  expect(screen.getByText(regenerated.text)).toBeTruthy();
  current.mockRestore();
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
  expect(createFormatter("en").t("outline.clarify.skip")).toBe(
    "Skip all questions",
  );
  for (const [count, word] of [
    [1, "1 question"],
    [2, "2 questions"],
  ] as const)
    expect(createFormatter("en").t("outline.clarify.badge", { count })).toBe(
      word,
    );
  expect(
    createFormatter("ar").t("outline.clarify.badge", { count: 2 }),
  ).not.toBe(createFormatter("en").t("outline.clarify.badge", { count: 2 }));
  expect("outline.clarify.save_first" in createFormatter("en")).toBe(false);
  for (const id of [
    "outline.save",
    "outline.confirm",
    "outline.back_preview",
  ] as const) {
    expect(createFormatter("ar").t(id)).not.toBe(createFormatter("en").t(id));
    expect(createFormatter("ar").t(id)).not.toMatch(/save|confirm|preview/i);
  }
  const en = createFormatter("en");
  const ar = createFormatter("ar");
  for (const id of ids) {
    expect(en.t(id).length).toBeGreaterThan(3);
    expect(ar.t(id)).not.toBe(en.t(id));
  }
});

it("marks model-provided text and options as auto direction", () => {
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
  expect(screen.getByText(questions[0].text).getAttribute("dir")).toBe("auto");
  expect(
    screen.getByRole("button", { name: "Start from zero" }).getAttribute("dir"),
  ).toBe("auto");
});

it("shows questions from a new preview instead of keeping the old ones", () => {
  const { service, clarify } = services();
  const props = {
    draft,
    dirty: false,
    onDraft: vi.fn(),
    service,
    clarify,
  };
  const { rerender } = render(<OutlineChat {...props} questions={questions} />);
  const fresh = [
    {
      question_id: "pace",
      text: "How fast do you want to go?",
      options: ["Slowly", "Quickly"],
    },
  ];
  rerender(<OutlineChat {...props} questions={fresh} />);
  expect(screen.getByText(fresh[0].text)).toBeTruthy();
  expect(screen.queryByText(questions[0].text)).toBeNull();
  // An unchanged question list (a new array each render) does not reset answered questions.
  rerender(<OutlineChat {...props} questions={fresh.map((q) => ({ ...q }))} />);
  expect(screen.getByText(fresh[0].text)).toBeTruthy();
});

it("reopens a stored answer when a regenerated question reuses its ID", () => {
  const { service, clarify } = services();
  const answeredDraft = {
    ...draft,
    clarifications: [
      {
        question_id: questions[0].question_id,
        question: questions[0].text,
        answer: questions[0].options[0],
      },
    ],
  };
  const props = {
    draft: answeredDraft,
    dirty: false,
    onDraft: vi.fn(),
    service,
    clarify,
  };
  const { rerender } = render(<OutlineChat {...props} questions={questions} />);
  expect(screen.queryByText(questions[0].text)).toBeNull();
  const regenerated = { ...questions[0], text: "Have you used loops?" };
  rerender(<OutlineChat {...props} questions={[regenerated, questions[1]]} />);
  expect(screen.getByText(regenerated.text)).toBeTruthy();
  expect(clarify.answer).not.toHaveBeenCalled();
});

it("clears an unaccepted answer quote when the next preview has zero questions", async () => {
  const { service, clarify } = services();
  const props = {
    draft,
    dirty: false,
    onDraft: vi.fn(),
    service,
    clarify,
  };
  const { rerender } = render(<OutlineChat {...props} questions={questions} />);
  fireEvent.click(screen.getByRole("button", { name: "Start from zero" }));
  await screen.findByRole("button", { name: /Confirm.*suggest change/ });
  rerender(<OutlineChat {...props} questions={[]} />);
  const input = screen.getByLabelText("Ask for an outline change");
  expect(input).toHaveValue("");
  expect(
    screen.queryByRole("button", { name: /Confirm.*suggest change/ }),
  ).toBeNull();
  expect(screen.queryByText(questions[0].text)).toBeNull();
  expect(clarify.skip).not.toHaveBeenCalled();
  expect(service.accept).not.toHaveBeenCalled();

  fireEvent.change(input, { target: { value: "Add more exercises" } });
  rerender(<OutlineChat {...props} questions={questions} />);
  expect(input).toHaveValue("Add more exercises");
});

it("reports the unanswered count so a closed mobile sheet can hint at it", async () => {
  const { service, clarify } = services();
  const onOpenQuestions = vi.fn();
  render(
    <OutlineChat
      draft={draft}
      dirty={false}
      onDraft={vi.fn()}
      service={service}
      clarify={clarify}
      questions={questions}
      onOpenQuestions={onOpenQuestions}
    />,
  );
  expect(onOpenQuestions).toHaveBeenLastCalledWith(2);
  fireEvent.click(screen.getByRole("button", { name: "Start from zero" }));
  await waitFor(() => expect(onOpenQuestions).toHaveBeenLastCalledWith(1));
});

it("shows a hint on the outline chat trigger", () => {
  render(
    <ResponsivePanel
      title="Outline chat"
      triggerLabel="Open outline chat"
      hint="2 questions"
      sheetId="outline_chat"
    >
      <p>body</p>
    </ResponsivePanel>,
  );
  expect(
    screen.getByRole("button", {
      name: "Open outline chat 2 questions",
      hidden: true,
    }),
  ).toBeTruthy();
});

it("emits outline_clarify_shown with the count only when questions display", () => {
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
  const shown = vi
    .mocked(posthog.capture)
    .mock.calls.filter(([event]) => event === "outline_clarify_shown");
  expect(shown).toHaveLength(1);
  expect(shown[0][1]).toMatchObject({
    question_count: 2,
    source: "client",
    distinct_id: learnerId,
  });
  expect(JSON.stringify(shown)).not.toContain("variables");
});

it("waits for the mobile sheet to open and deduplicates the visible count on remount", async () => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn().mockReturnValue({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  );
  const { service, clarify } = services();
  const previewDraft = { ...draft, id: `mobile-preview-${previewId}` };
  const shownCalls = () =>
    vi
      .mocked(posthog.capture)
      .mock.calls.filter(([event]) => event === "outline_clarify_shown");
  function ChatPanel() {
    const [visible, setVisible] = useState(false);
    const [unanswered, setUnanswered] = useState(0);
    return (
      <ResponsivePanel
        title="Outline chat"
        triggerLabel="Open outline chat"
        sheetId="outline_chat"
        hint={unanswered ? `${unanswered} questions` : undefined}
        onVisibilityChange={setVisible}
      >
        <OutlineChat
          draft={previewDraft}
          dirty={false}
          onDraft={vi.fn()}
          service={service}
          clarify={clarify}
          questions={questions}
          onOpenQuestions={setUnanswered}
          visible={visible}
        />
      </ResponsivePanel>
    );
  }

  const first = render(<ChatPanel />);
  await waitFor(() =>
    expect(
      screen.getByRole("button", { name: "Open outline chat 2 questions" }),
    ).toBeTruthy(),
  );
  expect(shownCalls()).toHaveLength(0);
  fireEvent.click(
    screen.getByRole("button", { name: "Open outline chat 2 questions" }),
  );
  await waitFor(() => expect(shownCalls()).toHaveLength(1));

  first.unmount();
  render(<ChatPanel />);
  fireEvent.click(
    screen.getByRole("button", { name: "Open outline chat 2 questions" }),
  );
  await waitFor(() => expect(shownCalls()).toHaveLength(1));
});

it("emits nothing when there are no questions", () => {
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
  expect(
    vi
      .mocked(posthog.capture)
      .mock.calls.filter(([event]) => event === "outline_clarify_shown"),
  ).toHaveLength(0);
});
