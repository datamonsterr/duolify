import { useEffect, useRef, useState } from "react";
import { session } from "../accounts/session";
import { Button } from "../design/Button";
import { ProposalDiff, type OutlineChange } from "../design/chat/ProposalDiff";
import { quoteAPI, type ActionQuote } from "../pricing/quotes";
import {
  trackGuidedUi,
  trackOutlineClarifyShown,
  trackQuoteShown,
} from "../../lib/analytics";
import { useUiPreferences } from "../design/localization/Preferences";
import type {
  Clarification,
  ClarifyingQuestion,
  OutlineDraft,
} from "./outline";

type Operation = {
  kind: OutlineChange["kind"];
  id: string;
  parent_id?: string;
  position?: number;
  title?: string;
  goal?: string;
};
export type Proposal = {
  id: string;
  draft_id: string;
  base_revision: number;
  base_outline?: OutlineDraft["outline"];
  request?: string;
  state: string;
  decision: string;
  operations: Operation[];
};
type Quote = Pick<
  ActionQuote,
  | "id"
  | "content_ceiling"
  | "pricing_version"
  | "daily_free_eligible"
  | "expires_at"
>;
export interface ProposalService {
  quote(draft: OutlineDraft, request: string): Promise<Quote>;
  accept(id: string): Promise<unknown>;
  generate(
    draft: OutlineDraft,
    request: string,
    quoteId: string,
  ): Promise<Proposal>;
  get(id: string, quoteId?: string): Promise<Proposal>;
  decide(
    id: string,
    action: "apply" | "discard" | "undo",
  ): Promise<{ proposal: Proposal; draft: OutlineDraft }>;
}
// Answers to the preview's clarifying questions (LQ-4). They are stored on the draft; they never
// change the outline. The structure changes only through the quoted proposal an answer requests.
export interface ClarifyService {
  answer(
    draft: OutlineDraft,
    answer: Clarification,
    questionIds: string[],
  ): Promise<OutlineDraft>;
  skip(
    draft: OutlineDraft,
    questionId: string,
    questionIds: string[],
  ): Promise<OutlineDraft>;
}
const clarifyPath = (draft: OutlineDraft) =>
  `/v1/outline-drafts/${encodeURIComponent(draft.id)}/clarifications`;
const clarifyApi: ClarifyService = {
  answer: (draft, answer, questionIds) =>
    session.request(clarifyPath(draft), "POST", {
      ...answer,
      question_ids: questionIds,
    }),
  skip: (draft, questionId, questionIds) =>
    session.request(clarifyPath(draft), "POST", {
      question_id: questionId,
      question_ids: questionIds,
      skipped: true,
    }),
};
function matchesClarification(
  question: ClarifyingQuestion,
  answer: Clarification,
) {
  return (
    question.question_id === answer.question_id &&
    question.text.trim() === answer.question
  );
}
function unansweredQuestions(
  questions: ClarifyingQuestion[],
  draft: OutlineDraft,
  skipped: string[] = [],
) {
  return questions.filter(
    (question) =>
      !skipped.includes(question.question_id) &&
      !draft.clarifications?.some((answer) =>
        matchesClarification(question, answer),
      ),
  );
}
function skippedKey(draft: OutlineDraft, previewKey: string) {
  const owner = session.current()?.id;
  return owner
    ? `outline-clarify-skipped:${owner}:${draft.id}:${previewKey}`
    : undefined;
}
function readSkipped(key: string | undefined): string[] {
  try {
    const value: unknown = key
      ? JSON.parse(sessionStorage.getItem(key) || "[]")
      : [];
    return Array.isArray(value)
      ? value.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}
const input = (draft: OutlineDraft, request: string) => ({
  draft_id: draft.id,
  expected_revision: draft.revision,
  request,
});
const api: ProposalService = {
  quote: (draft, request) =>
    session.request(
      "/v1/outline-proposals/quote",
      "POST",
      input(draft, request),
    ),
  accept: quoteAPI.accept,
  generate: (draft, request, quoteId) =>
    session.request("/v1/outline-proposals", "POST", {
      ...input(draft, request),
      quote_id: quoteId,
    }),
  get: (id, quoteId) =>
    session.request(
      `/v1/outline-proposals/${encodeURIComponent(id)}${quoteId ? `?quote_id=${encodeURIComponent(quoteId)}` : ""}`,
    ),
  decide: (id, action) =>
    session.request(
      `/v1/outline-proposals/${encodeURIComponent(id)}/${action}`,
      "POST",
      {},
    ),
};
function recoveryKey(id: string) {
  const owner = session.current()?.id;
  return owner ? `outline-proposal:${owner}:${id}` : undefined;
}
function remember(key: string | undefined, value: unknown) {
  try {
    if (key) sessionStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* The mounted request remains available when storage is full. */
  }
}
function restore(key: string | undefined): {
  request?: string;
  quoteId?: string;
  proposalId?: string;
  clarification?: Clarification;
} {
  try {
    return key ? (JSON.parse(sessionStorage.getItem(key) || "{}") ?? {}) : {};
  } catch {
    return {};
  }
}
export function OutlineChat({
  draft,
  dirty,
  onDraft,
  onReload,
  service = api,
  questions = [],
  visible = true,
  clarify = clarifyApi,
  onOpenQuestions,
  onClarificationPending,
}: {
  draft: OutlineDraft;
  dirty: boolean;
  onDraft: (draft: OutlineDraft) => void;
  onReload?: () => Promise<void>;
  service?: ProposalService;
  questions?: ClarifyingQuestion[];
  visible?: boolean;
  clarify?: ClarifyService;
  // Reports how many questions are still unanswered (the closed mobile sheet shows a hint).
  onOpenQuestions?: (count: number) => void;
  onClarificationPending?: (pending: boolean) => void;
}) {
  const { t } = useUiPreferences();
  const questionsKey = JSON.stringify(questions);
  const answeredKey = JSON.stringify(draft.clarifications ?? []);
  const previewKey = `${draft.id}:${questionsKey}`;
  const skipStorageKey = skippedKey(draft, questionsKey);
  const [skippedState, setSkippedState] = useState(() => ({
    key: previewKey,
    ids: readSkipped(skipStorageKey),
  }));
  const skipped =
    skippedState.key === previewKey
      ? skippedState.ids
      : readSkipped(skipStorageKey);
  function setSkipped(ids: string[]) {
    setSkippedState({ key: previewKey, ids });
  }
  const questionStateKey = `${previewKey}:${answeredKey}`;
  const [questionState, setQuestionState] = useState(() => ({
    key: questionStateKey,
    open: unansweredQuestions(questions, draft, skipped),
  }));
  const open =
    questionState.key === questionStateKey
      ? questionState.open
      : unansweredQuestions(questions, draft, skipped);
  function setOpen(
    update:
      | ClarifyingQuestion[]
      | ((current: ClarifyingQuestion[]) => ClarifyingQuestion[]),
  ) {
    setQuestionState({
      key: questionStateKey,
      open: typeof update === "function" ? update(open) : update,
    });
  }
  const pendingQuestionCount = unansweredQuestions(
    questions,
    draft,
    skipped,
  ).length;
  useEffect(() => {
    if (visible && pendingQuestionCount > 0)
      trackOutlineClarifyShown(previewKey, pendingQuestionCount);
  }, [visible, pendingQuestionCount, previewKey]);
  useEffect(() => {
    onOpenQuestions?.(open.length);
  }, [open.length, onOpenQuestions]);
  const quoteRegion = useRef<HTMLDivElement>(null);
  const requestBox = useRef<HTMLTextAreaElement>(null);
  const focusAfter = useRef<"quote" | "request" | undefined>(undefined);
  const key = recoveryKey(draft.id);
  const [saved] = useState(() => restore(key));
  const [request, setRequest] = useState(saved.request ?? "");
  const [requestClarification, setRequestClarification] = useState(
    saved.clarification,
  );
  const [pendingQuote, setQuote] = useState<Quote>();
  const [quoteRevision, setQuoteRevision] = useState(0);
  const [proposal, setProposal] = useState<Proposal>();
  const [resumeId, setResumeId] = useState(saved.proposalId ?? "");
  const [resumeQuote, setResumeQuote] = useState(saved.quoteId ?? "");
  const [busy, setBusy] = useState(false);
  const staleAnswer =
    requestClarification &&
    !questions.some((question) =>
      matchesClarification(question, requestClarification),
    );
  const quote = staleAnswer ? undefined : pendingQuote;
  if (staleAnswer && !busy) {
    setRequest("");
    setRequestClarification(undefined);
    setQuote(undefined);
  }
  useEffect(() => {
    if (!key) return;
    const { clarification } = restore(key);
    if (
      clarification &&
      !questions.some((question) =>
        matchesClarification(question, clarification),
      )
    )
      remember(key, {});
  }, [key, questions, busy]);
  const lock = useRef(false);
  const decisionStatus = useRef<HTMLParagraphElement>(null);
  const [error, setError] = useState("");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (quote)
      trackQuoteShown({
        quote_id: quote.id,
        feature: "outline_chat_change",
        pricing_version: quote.pricing_version,
      });
  }, [quote]);
  useEffect(() => {
    // The answered question's button is gone: put focus where the Learner continues.
    if (focusAfter.current === "quote" && quote) {
      focusAfter.current = undefined;
      quoteRegion.current?.focus();
    } else if (focusAfter.current === "request" && open.length === 0) {
      focusAfter.current = undefined;
      requestBox.current?.focus();
    }
  }, [quote, open.length]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (proposal?.decision) decisionStatus.current?.focus();
  }, [proposal?.decision]);
  const stale =
    !!proposal &&
    proposal.decision === "" &&
    (dirty || proposal.base_revision !== draft.revision);
  const expired =
    !!quote &&
    (Date.parse(quote.expires_at) <= now || quoteRevision !== draft.revision);
  async function run(work: () => Promise<void>, updatesClarifications = false) {
    if (lock.current) return;
    lock.current = true;
    if (updatesClarifications) onClarificationPending?.(true);
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (e) {
      setError(
        `${e instanceof Error ? e.message : "Connection unavailable."} Your outline and request are kept.`,
      );
    } finally {
      lock.current = false;
      setBusy(false);
      if (updatesClarifications) onClarificationPending?.(false);
    }
  }
  function received(p: Proposal) {
    setProposal(p);
    setResumeId(p.id);
    if (!request && p.request) setRequest(p.request);
    if (p.state === "failed") {
      setResumeQuote("");
      setError(
        "Couldn't suggest a change. Any reserved credits were released. Review a fresh quote to retry.",
      );
    }
    remember(key, {
      request: request || p.request,
      proposalId: p.id,
      quoteId:
        p.state === "pending" || p.state === "validated"
          ? resumeQuote
          : undefined,
    });
  }
  async function decide(action: "apply" | "discard" | "undo") {
    if (!proposal || (action !== "discard" && dirty)) return;
    await run(async () => {
      const result = await service.decide(proposal.id, action);
      setProposal(result.proposal);
      if (action !== "discard") onDraft(result.draft);
      remember(key, { request, proposalId: proposal.id });
    });
  }
  async function answer(question: ClarifyingQuestion, option: string) {
    if (dirty) return;
    await run(async () => {
      const clarification = {
        question_id: question.question_id,
        question: question.text.trim(),
        answer: option.trim(),
      };
      let saved: OutlineDraft;
      try {
        saved = await clarify.answer(
          draft,
          clarification,
          questions.map((item) => item.question_id),
        );
      } catch {
        setError(t("outline.clarify.error"));
        return;
      }
      onDraft(saved);
      setOpen((current) =>
        current.filter((item) => item.question_id !== question.question_id),
      );
      // The answer becomes an ordinary outline-chat request: quote, consent, proposal, Apply.
      const text = `${question.text} ${option}`.slice(0, 1000);
      setRequest(text);
      setRequestClarification(clarification);
      setProposal(undefined);
      setQuote(undefined);
      remember(key, { request: text, clarification });
      focusAfter.current = "quote";
      setQuote(await service.quote(saved, text));
      setQuoteRevision(saved.revision);
    }, true);
  }
  async function skipAll() {
    if (dirty) return;
    await run(async () => {
      const questionIds = questions.map((question) => question.question_id);
      const next = [...skipped];
      let saved = draft;
      try {
        for (const { question_id } of open) {
          saved = await clarify.skip(saved, question_id, questionIds);
          next.push(question_id);
        }
      } finally {
        if (next.length > skipped.length) {
          onDraft(saved);
          setSkipped(next);
          remember(skipStorageKey, next);
          const remaining = unansweredQuestions(questions, saved, next);
          if (remaining.length === 0) focusAfter.current = "request";
          setOpen(remaining);
        }
      }
    }, true);
  }
  const names = new Map(
    (proposal?.base_outline ?? draft.outline).flatMap(
      (u) =>
        [[u.id, u.title], ...u.lessons.map((l) => [l.id, l.title])] as [
          string,
          string,
        ][],
    ),
  );
  return (
    <aside className="outline-chat" aria-label="Outline chat">
      <h3>Shape your outline</h3>
      <p>
        Ask for a suggestion, then review its diff. Apply, Discard and Undo are
        free.
      </p>
      {open.length > 0 && (
        <section aria-label={t("outline.clarify.title")}>
          <h4>{t("outline.clarify.title")}</h4>
          <p>{t("outline.clarify.help")}</p>
          {open.map((question) => (
            <div
              key={question.question_id}
              role="group"
              aria-label={question.text}
            >
              <p dir="auto">{question.text}</p>
              {question.options.map((option) => (
                <Button
                  key={option}
                  variant="secondary"
                  dir="auto"
                  disabled={busy || dirty}
                  onClick={() => void answer(question, option)}
                >
                  {option}
                </Button>
              ))}
            </div>
          ))}
          <Button
            variant="quiet"
            className="outline-clarify-skip"
            disabled={busy || dirty}
            onClick={() => void skipAll()}
          >
            {t("outline.clarify.skip")}
          </Button>
        </section>
      )}
      <label>
        Ask for an outline change
        <textarea
          ref={requestBox}
          maxLength={1000}
          value={staleAnswer ? "" : request}
          disabled={busy}
          onChange={(e) => {
            setRequest(e.target.value);
            setRequestClarification(undefined);
            setQuote(undefined);
            remember(key, {
              request: e.target.value,
              proposalId: resumeId,
              quoteId: resumeQuote || undefined,
            });
          }}
        />
      </label>
      {dirty && (
        <p>Save your manual edits before requesting or applying a change.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {stale && (
        <p role="alert">
          Proposal out of date. Your manual edits are kept. Reload the outline
          and review a fresh quote.
        </p>
      )}
      {(stale || error) && onReload && (
        <Button
          variant="quiet"
          disabled={busy || dirty}
          onClick={() => void run(onReload)}
        >
          Reload saved outline
        </Button>
      )}
      {quote && (
        <div role="status" tabIndex={-1} ref={quoteRegion}>
          <p>
            Up to {quote.content_ceiling} credits · Pricing version{" "}
            {quote.pricing_version}
          </p>
          <p>
            {quote.daily_free_eligible
              ? "Daily free credits eligible, then purchased credits."
              : "Purchased credits required."}
          </p>
          <p>
            A valid delivered proposal uses credits even if discarded. Manual
            edits remain free.
          </p>
          <p>Expires {new Date(quote.expires_at).toLocaleString()}</p>
          {expired ? (
            <p role="alert">
              Quote expired or outline changed. Review a fresh quote.
            </p>
          ) : (
            <Button
              disabled={busy || dirty}
              onClick={() =>
                void run(async () => {
                  if (expired || dirty) return;
                  await service.accept(quote.id);
                  setRequestClarification(undefined);
                  setResumeQuote(quote.id);
                  setResumeId("");
                  setProposal(undefined);
                  remember(key, { request, quoteId: quote.id });
                  setQuote(undefined);
                  trackGuidedUi({
                    event: "ui_control_activated",
                    surface: "outline",
                    controlId: "outline_change_requested",
                  });
                  received(await service.generate(draft, request, quote.id));
                })
              }
            >
              Confirm &amp; suggest change
            </Button>
          )}
        </div>
      )}
      <Button
        disabled={
          busy || dirty || !request.trim() || (!!resumeQuote && !proposal)
        }
        onClick={() =>
          void run(async () => {
            setQuote(undefined);
            setQuote(await service.quote(draft, request));
            setQuoteRevision(draft.revision);
          })
        }
      >
        {quote || stale || proposal?.state === "failed"
          ? "Review fresh change cost"
          : "Review change cost"}
      </Button>
      {(resumeId || resumeQuote) && (
        <Button
          variant="quiet"
          disabled={busy}
          onClick={() =>
            void run(async () =>
              received(
                await service.get(resumeId, resumeId ? undefined : resumeQuote),
              ),
            )
          }
        >
          Resume proposal
        </Button>
      )}
      {busy && <p role="status">Preparing change… Your outline is kept.</p>}
      {proposal &&
        (proposal.state === "pending" || proposal.state === "validated") && (
          <p role="status">
            Delivery pending. Resume this proposal without resending.
          </p>
        )}
      {proposal?.state === "delivered" && !proposal.decision && (
        <p>
          Based on saved revision {proposal.base_revision}. Your outline changes
          only when you Apply.
        </p>
      )}
      {proposal?.state === "delivered" && !proposal.decision && (
        <ProposalDiff
          proposal={{
            id: proposal.id,
            changes: (proposal.operations ?? []).map((op, index) => ({
              id: `${index}:${op.id}`,
              kind: op.kind,
              description:
                op.kind === "moved"
                  ? `${names.get(op.id) ?? op.id} → position ${(op.position ?? 0) + 1}${op.parent_id ? ` in ${names.get(op.parent_id) ?? op.parent_id}` : ""}`
                  : op.kind === "retitled"
                    ? `${names.get(op.id) ?? op.id} → ${op.title}`
                    : (op.title ?? names.get(op.id) ?? op.id),
            })),
          }}
          pending={busy}
          disableApply={stale}
          outlineControls
          onApply={() => void decide("apply")}
          onDiscard={() => void decide("discard")}
        />
      )}
      {proposal?.decision && (
        <p role="status" tabIndex={-1} ref={decisionStatus}>
          Proposal {proposal.decision}.
        </p>
      )}
      {proposal?.decision === "applied" && (
        <Button
          disabled={busy || dirty}
          onClick={() => {
            trackGuidedUi({
              event: "ui_control_activated",
              surface: "outline",
              controlId: "outline_undo",
            });
            void decide("undo");
          }}
        >
          Undo proposal
        </Button>
      )}
    </aside>
  );
}
