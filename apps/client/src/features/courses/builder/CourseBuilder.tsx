import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { session as auth } from "../../accounts/session";
import { takeTopic } from "../../onboarding/handoff";
import { AppLink, navigateTo } from "../../../lib/navigation";
import type { Course } from "../../../lib/api";
import { Icon } from "../../design/Icon";
import { ActionFooter } from "../../design/sheet/ActionFooter";
import type { Pricing } from "../../pricing/types";
import {
  createBuilderSession,
  type BuilderSession,
  type BuilderSessionRequest,
} from "./api";
import { useBuilderSession } from "./useBuilderSession";
import type { BuilderAction } from "./protocol";
import type { ActionValue } from "./blocks/BlockRenderer";
import {
  BuilderComposer,
  BuilderLayout,
  BuilderTurn,
  type BuilderStep,
} from "./BuilderLayout";
import { BriefQuestions, AssistantTurn } from "./BriefQuestions";
import { BriefDetails } from "./BriefDetails";
import { GuidePicker } from "./GuidePicker";
import {
  CONFIRMATION,
  applyAnswer,
  briefAnswers,
  confirmationStamp,
  defaults,
  detailIds,
  guidedDone,
  hasText,
  stageOf,
  type Answers,
  type Editing,
} from "./briefState";
import { BlockRenderer } from "./blocks/BlockRenderer";
import { CheckpointsPanel } from "./CheckpointsPanel";
import { deriveCheckpoints, type ReopenTarget } from "./checkpoints";
import { builderCopy as c } from "./messages";
import { PlanCard, PlanOutlineCard } from "./PlanCard";
import {
  CREATED_STATES,
  createRequest,
  planBlockOf,
  planIsStale,
  usePlanOutline,
} from "./plan-card";
import { PreviewPanel } from "./PreviewPanel";
import { RevisionComposer } from "./RevisionComposer";
import { usePreviewList, usePreviewVersion } from "./preview";
import {
  approveActionFor,
  approveRequest,
  blockedFeedbackNote,
  revisionActionFor,
  revisionFeedback,
  revisionRequest,
} from "./revision";
import { revisionCopy as rc } from "./revision-messages";
import { APPROVE_ROUTED } from "./flags";
import { planCardCopy as pc } from "./plan-card-messages";

const request: BuilderSessionRequest = (path, method, body, headers) =>
  auth.request(path, method, body, headers);

const labels = {
  close: c.close,
  steps: c.steps,
  sidebar: c.sidebar,
  collapseSidebar: c.collapseSidebar,
  expandSidebar: c.expandSidebar,
  checkpoints: c.checkpoints,
  preview: c.preview,
  openCheckpoints: c.openCheckpoints,
  openPreview: c.openPreview,
  sheet: c.sheet,
  openSheet: c.openSheet,
  complete: c.courseReady,
};

export function CourseBuilder({
  owner,
  sessionId,
  initialTopic,
  onClose,
  onLost,
  guideSlot,
  approveRouted = APPROVE_ROUTED,
}: {
  owner: string;
  sessionId: string;
  initialTopic?: string | null;
  onClose: () => void;
  /** The server no longer knows this session. */
  onLost?: () => void;
  /** Replaces the guide picker, for hosts that supply their own. */
  guideSlot?: ReactNode;
  /** False renders the refine card without Approve. */
  approveRouted?: boolean;
}) {
  const builder = useBuilderSession(owner, sessionId);
  const [editing, setEditing] = useState<Editing>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [createFailed, setCreateFailed] = useState(false);
  const topicSaved = useRef(false);
  const head: BuilderSession | null = builder.session;
  const built = head?.state === "built";
  const approved =
    built ||
    !!head?.approved_at ||
    head?.state === "building" ||
    head?.state === "build_failed";
  const canPriceApproval = approveRouted && head?.state === "preview_ready";
  const [approvalPrice, setApprovalPrice] = useState<number | null>(null);
  const builtCourseId = built ? head.course_id : null;
  const [lesson, setLesson] = useState<{
    courseId: string;
    id: string | null;
  } | null>(null);
  useEffect(() => {
    if (!canPriceApproval) return;
    let current = true;
    void request<Pick<Pricing, "actions">>("/v1/pricing", "GET").then(
      (pricing) => {
        if (current)
          setApprovalPrice(pricing?.actions?.outline?.credits ?? null);
      },
      () => {
        if (current) setApprovalPrice(null);
      },
    );
    return () => {
      current = false;
    };
  }, [canPriceApproval]);
  useEffect(() => {
    if (!builtCourseId) return;
    let current = true;
    void request<Pick<Course, "units">>(
      `/v1/courses/${encodeURIComponent(builtCourseId)}`,
      "GET",
    ).then(
      (course) => {
        if (current)
          setLesson({
            courseId: builtCourseId,
            id: course?.units?.[0]?.lessons?.[0]?.id ?? null,
          });
      },
      () => {
        if (current) setLesson({ courseId: builtCourseId, id: null });
      },
    );
    return () => {
      current = false;
    };
  }, [builtCourseId]);
  const answers: Answers = { ...head?.answers, ...builder.pendingAnswers };
  const revisions = head?.checkpoint_revisions ?? {};
  const outline = usePlanOutline(request, sessionId, head?.plan_id ?? null);
  const preview = usePreviewVersion(
    request,
    sessionId,
    head?.selected_preview_version_id ?? null,
  );
  const headVersionId = head?.head_preview_version_id ?? null;
  const versions = usePreviewList(request, sessionId, headVersionId);
  const [chips, setChips] = useState<string[]>([]);
  const [refineNote, setRefineNote] = useState<string | null>(null);
  // While the job runs, the canonical snapshot is re-read so progress is the server's own.
  const working =
    head?.state === "creating" ||
    head?.state === "preview_generating" ||
    head?.state === "revising" ||
    head?.state === "building";
  const refresh = builder.refresh;
  useEffect(() => {
    if (!working) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [working, refresh]);

  const persist = builder.save;
  const save = useCallback(
    async (next: Answers, detail?: string) => {
      try {
        const saved = await builder.save(next, detail);
        setFailed(false);
        return saved;
      } catch {
        setFailed(true);
        return null;
      }
    },
    [builder],
  );

  useEffect(() => {
    if (builder.ready && !head) onLost?.();
  }, [builder.ready, head, onLost]);
  useEffect(() => {
    if (!head || topicSaved.current) return;
    topicSaved.current = true;
    if (initialTopic && !hasText(head.answers.topic))
      persist({ topic: initialTopic.trim().slice(0, 500) }).catch(() =>
        setFailed(true),
      );
  }, [head, initialTopic, persist]);

  async function onAction(action: BuilderAction, value?: ActionValue) {
    const id = action.target_ids[0];
    if (action.kind === "edit_checkpoint") {
      setEditing(
        id === "details" ? "details" : id === "purpose" ? "purpose" : "guided",
      );
      return;
    }
    if (action.kind === "change_details") {
      setEditing("details");
      return;
    }
    if (action.kind === "create_course") {
      void createCourse(action);
      return;
    }
    if (action.kind === "stop_job" || action.kind === "retry_job") {
      void controlJob(action);
      return;
    }
    if (action.kind === "open_preview") return; // The Preview panel already shows this version.
    if (action.kind === "retry_plan") {
      void draftPlan();
      return;
    }
    if (action.kind !== "answer") return;
    const next = applyAnswer({}, id, value);
    if (!(id in next)) return;
    const detail = detailIds.find((field) => field === id);
    const saved = await save({ [id]: next[id] }, detail);
    if (!saved) return;
    if (id === "focus_topics" || (id === "purpose" && editing === "purpose"))
      setEditing(null);
  }

  // Draft the plan for the confirmed details; the server answers with a plan or status.error turn.
  async function draftPlan() {
    setBusy(true);
    try {
      await builder.step("plan");
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  // Free create: bound to the saved plan id and revision, the server saves the course once.
  async function createCourse(action: BuilderAction) {
    if (!head || busy) return;
    setBusy(true);
    setCreateFailed(false);
    try {
      await builder.step(
        "create",
        createRequest(
          sessionId,
          head,
          action.target_ids[0] ?? head.plan_id ?? "",
          action.action_id,
        ).body,
      );
    } catch {
      setCreateFailed(true);
    }
    setBusy(false);
  }

  // Stop or retry the creation job named by the action; the server owns what happens next.
  async function controlJob(action: BuilderAction) {
    const job = action.target_ids[0];
    if (!job || busy) return;
    setBusy(true);
    try {
      await builder.step(action.kind === "stop_job" ? "stop" : "retry", {
        action_id: action.action_id,
        job_id: job,
      });
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }

  async function makePlan() {
    setBusy(true);
    // Persist every requested detail (defaults included) under the API's Brief keys, stamp the
    // revisions seen, then let the server confirm the brief and draft the plan.
    const fill: Answers = {};
    for (const id of detailIds)
      if (answers[id] === undefined)
        fill[id] = defaults[id as keyof typeof defaults];
    const saved = await save({
      ...fill,
      ...briefAnswers({ ...answers, ...fill }),
    });
    const confirmed =
      saved &&
      (await save({
        [CONFIRMATION]: confirmationStamp(saved.checkpoint_revisions),
      }));
    if (confirmed) {
      try {
        await builder.step("confirm-details");
        setEditing(null);
        await builder.step("plan");
        setFailed(false);
      } catch {
        setFailed(true);
      }
    }
    setBusy(false);
  }

  // Update lesson: free. Chips and the composer's text travel in one request that refines the
  // head version; the server answers with progress, then a diff and the new version.
  async function reviseLesson(extra: string) {
    if (!head || busy || !headVersionId) return;
    const feedback = revisionFeedback(chips, extra);
    const action = revisionActionFor(head, headVersionId);
    if (!feedback || !action) {
      setRefineNote(rc.needFeedback);
      return;
    }
    setBusy(true);
    setRefineNote(null);
    try {
      await builder.step(
        "revisions",
        revisionRequest(action.action_id, headVersionId, feedback),
      );
      setChips([]);
      setText("");
    } catch (error) {
      // A blocked request keeps the chips and the typed text so the learner can reword.
      const status = (error as { status?: number } | null)?.status;
      setRefineNote(
        blockedFeedbackNote(error, rc.reword) ??
          (status === 409 ? rc.conflict : rc.failed),
      );
    }
    setBusy(false);
  }

  async function chooseVersion(versionId: string) {
    if (busy || versionId === head?.selected_preview_version_id) return;
    setBusy(true);
    setRefineNote(null);
    try {
      await builder.select(versionId);
    } catch {
      setRefineNote(rc.selectFailed);
    }
    setBusy(false);
  }

  // Approve names the version on screen and the saved plan. The server publishes no Approve
  // action before approval (its receipt carries it afterwards), so a session action is used when
  // one targets the version and otherwise a fresh opaque ID is minted; the server binds either to
  // one snapshot, so a repeated press can never charge twice. A refusal (402 insufficient credits,
  // 429) is a status.error turn the transcript shows, so only other failures set a note here.
  async function approveSelected() {
    const versionId = head?.selected_preview_version_id;
    if (!head || !versionId || !head.plan_id || busy || !approveRouted) return;
    setBusy(true);
    setRefineNote(null);
    try {
      await builder.step(
        "approve",
        approveRequest(
          approveActionFor(head, versionId)?.action_id ?? crypto.randomUUID(),
          versionId,
          head.plan_id,
        ),
      );
    } catch (error) {
      const status = (error as { status?: number } | null)?.status;
      if (status !== 402 && status !== 429)
        setRefineNote(status === 409 ? rc.conflict : rc.failed);
    }
    setBusy(false);
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    if (head?.state === "preview_ready" && headVersionId) {
      void reviseLesson(value);
      return;
    }
    setText("");
    if (!hasText(answers.topic)) void save({ topic: value.slice(0, 500) });
    else if (
      stageOf(answers, editing) === "guided" &&
      !hasText(answers.purpose)
    )
      void onAction(
        {
          action_id: "composer",
          kind: "answer",
          expected_session_revision: 0,
          target_ids: ["purpose"],
        },
        { other: value },
      );
    else void save({ notes: value.slice(0, 500) });
  }

  if (!builder.ready || !head) return <p role="status">{c.loading}</p>;
  const stage = stageOf(answers, editing);
  const order = ["guided", "details", "plan"] as const;
  const created = CREATED_STATES.has(head.state);
  const at = created ? 3 : stage === "topic" ? 0 : order.indexOf(stage);
  const phases = [c.phaseGuided, c.phaseDetails, c.phasePlan, c.phaseRefine];
  const steps: BuilderStep[] = phases.map((name, i) => ({
    id: String(i),
    label: name,
    state: built || i < at ? "done" : i === at ? "now" : "todo",
  }));
  const lastTurn = head.turns[head.turns.length - 1];
  const planTurn =
    head.state === "plan_ready" || head.state === "plan_failed"
      ? lastTurn
      : created
        ? [...head.turns].reverse().find((turn) => planBlockOf(turn))
        : undefined;
  const planBlock = planBlockOf(planTurn);
  const pending = Object.keys(builder.pendingAnswers ?? {}).length > 0;
  const stale =
    !!planBlock &&
    planIsStale({
      block: planBlock,
      session: head,
      checkpointsStale: deriveCheckpoints(answers, revisions).groups.some(
        (g) => g.stale,
      ),
      editing: editing !== null,
      pendingEdits: pending,
    });
  const checkpoints = deriveCheckpoints(
    answers,
    revisions,
    c,
    planBlock
      ? {
          planned: true,
          stale,
          created,
          summary: `${pc.lessonsCount(planBlock.payload.lesson_count)} · ${pc.unitsCount(planBlock.payload.unit_count)}`,
          reviewed: approved || versions.length > 1,
          built,
        }
      : undefined,
  );
  const readyNumber =
    versions.find((v) => v.version_id === headVersionId)?.version_number ??
    (
      lastTurn?.blocks.find((b) => b.type === "preview.lesson")?.payload as
        { version_number?: number } | undefined
    )?.version_number;
  const reopen = (target: ReopenTarget) => setEditing(target);
  const options = {
    sessionId,
    answers,
    revisions,
    editing,
    onAction,
    disabled: builder.error !== null && !head,
  };
  const coursePath =
    builtCourseId && `/course/${encodeURIComponent(builtCourseId)}`;
  const firstLesson = lesson?.courseId === builtCourseId ? lesson : null;
  const lessonPath =
    firstLesson?.id && coursePath
      ? `/lesson/${encodeURIComponent(firstLesson.id)}?${new URLSearchParams({ returnTo: coursePath })}`
      : null;
  const estimate = canPriceApproval ? approvalPrice : null;
  const credits = approved
    ? undefined
    : estimate === null
      ? { label: c.previewFree }
      : { label: c.approvePrice(estimate), estimate: true };
  return (
    <BuilderLayout
      viewerId={owner}
      title={c.title}
      onClose={onClose}
      steps={steps}
      credits={credits}
      labels={labels}
      checkpointCount={`${checkpoints.done}/${checkpoints.total}`}
      previewCount={
        preview.status === "ready"
          ? pc.chipLesson(preview.version.version_number)
          : outline && (planBlock || created)
            ? pc.chipOutline
            : c.draft
      }
      checkpoints={<CheckpointsPanel model={checkpoints} onReopen={reopen} />}
      preview={
        <>
          {outline && (planBlock || created) ? (
            <PlanOutlineCard outline={outline} stale={stale} />
          ) : (
            preview.status === "idle" && <p>{c.previewEmpty}</p>
          )}
          <PreviewPanel
            state={preview}
            versions={versions}
            selectedId={head.selected_preview_version_id}
            busy={busy}
            lessonTitle={outline?.units[0]?.lessons[0]?.title}
            onSelect={(id) => void chooseVersion(id)}
          />
        </>
      }
      composer={
        built ? (
          coursePath && (
            <ActionFooter>
              {firstLesson ? (
                <AppLink
                  className="duo-button primary"
                  href={lessonPath ?? coursePath}
                >
                  {lessonPath ? c.startLesson : c.openCourse}
                </AppLink>
              ) : (
                <p role="status">{c.loadingLesson}</p>
              )}
            </ActionFooter>
          )
        ) : (
          <form onSubmit={submit}>
            <BuilderComposer
              answering={`${c.answering} · ${phases[at]}`}
              textarea={
                <textarea
                  aria-label={c.messageLabel}
                  rows={2}
                  placeholder={c.placeholder}
                  value={text}
                  maxLength={500}
                  onChange={(event) => setText(event.target.value)}
                />
              }
              send={
                <button
                  type="submit"
                  className="builder-send"
                  aria-label={c.send}
                  disabled={!text.trim()}
                >
                  <Icon name="send" className="builder-icon" />
                </button>
              }
            />
          </form>
        )
      }
    >
      {hasText(answers.topic) ? (
        <BuilderTurn
          side="user"
          author={c.you}
          avatar={initialsOf(auth.current()?.display_name)}
          bubble={String(answers.topic)}
        />
      ) : (
        <AssistantTurn bubble={c.askTopic} />
      )}
      {stage !== "topic" && <BriefQuestions {...options} />}
      {(stage === "details" ||
        stage === "plan" ||
        (Array.isArray(answers[CONFIRMATION]) && guidedDone(answers))) &&
        stage !== "guided" && (
          <BriefDetails
            {...options}
            guideSlot={
              guideSlot ?? (
                <GuidePicker
                  sessionId={sessionId}
                  selected={
                    answers.character_id === undefined
                      ? undefined
                      : typeof answers.character_id === "string"
                        ? answers.character_id
                        : null
                  }
                  onSelect={(id) => void save({ character_id: id })}
                  disabled={busy}
                />
              )
            }
            onMakePlan={() => void makePlan()}
            onBack={() => setEditing("guided")}
            busy={busy}
          />
        )}
      {stage === "plan" && planTurn && (
        <AssistantTurn step={c.stepPlan}>
          {planBlock ? (
            <PlanCard
              block={planBlock}
              stale={stale}
              created={created}
              approved={approved}
              built={built}
              busy={busy}
              failed={createFailed}
              onAction={(action) => void onAction(action)}
            />
          ) : (
            <BlockRenderer
              turn={planTurn}
              onAction={(action) => void onAction(action)}
              disabled={busy}
            />
          )}
        </AssistantTurn>
      )}
      {created && lastTurn && lastTurn !== planTurn && (
        <AssistantTurn
          step={built ? c.courseReady : c.stepPreview}
          bubble={
            head.state === "preview_ready" && readyNumber
              ? rc.ready(readyNumber)
              : undefined
          }
        >
          <BlockRenderer
            turn={lastTurn}
            onAction={(action) => void onAction(action)}
            disabled={busy}
          />
          {head.state === "preview_ready" && headVersionId && (
            <RevisionComposer
              chips={chips}
              onToggle={(chip) =>
                setChips((now) =>
                  now.includes(chip)
                    ? now.filter((id) => id !== chip)
                    : [...now, chip],
                )
              }
              onUpdate={() => void reviseLesson(text)}
              onApprove={() => void approveSelected()}
              busy={busy}
              canUpdate={
                head.selected_preview_version_id === headVersionId &&
                !!revisionFeedback(chips, text)
              }
              canApprove={approveRouted && !!head.selected_preview_version_id}
              hint={
                refineNote ??
                (head.selected_preview_version_id !== headVersionId
                  ? rc.latestOnly
                  : approveRouted
                    ? rc.free
                    : `${rc.free} ${rc.approveSoon}`)
              }
            />
          )}
        </AssistantTurn>
      )}
      {stage === "plan" && !planTurn && (
        <AssistantTurn step={c.stepPlan} bubble={c.planSoon} />
      )}
      {failed && !lastTurn?.blocks.some((b) => b.type === "status.error") && (
        <p role="alert">{c.saveFailed}</p>
      )}
    </BuilderLayout>
  );
}

/** Up to two letters of the learner's name for their turn avatar; a dot when unknown. */
function initialsOf(name: string | undefined) {
  const letters = (name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => Array.from(word)[0]?.toUpperCase() ?? "")
    .join("");
  return letters || "•";
}

const sessionKey = (owner: string) => `duolify.builder-session-id:${owner}`;

/** Route entry: resume or create the builder session, hand off the onboarding topic. */
export function CourseBuilderPage() {
  const owner = auth.current()?.id ?? "";
  const [id, setId] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem(sessionKey(owner));
    } catch {
      return null;
    }
  });
  const [topic] = useState(() => takeTopic(owner));
  const creating = useRef(false);
  useEffect(() => {
    if (id || creating.current) return;
    creating.current = true;
    void createBuilderSession(
      (path, method, body, headers) =>
        auth.request(path, method, body, headers),
      crypto.randomUUID(),
    )
      .then((created) => {
        try {
          sessionStorage.setItem(sessionKey(owner), created.session_id);
        } catch {
          /* The session stays usable until reload. */
        }
        setId(created.session_id);
      })
      .finally(() => {
        creating.current = false;
      });
  }, [id, owner]);
  if (!id) return <p role="status">{c.loading}</p>;
  return (
    <CourseBuilder
      owner={owner}
      sessionId={id}
      initialTopic={topic}
      onClose={() => navigateTo("/courses")}
      onLost={() => {
        try {
          sessionStorage.removeItem(sessionKey(owner));
        } catch {
          /* ignore */
        }
        setId(null);
      }}
    />
  );
}
