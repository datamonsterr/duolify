import { useEffect, useState } from "react";
import type { BuilderSession, BuilderSessionRequest } from "./api";
import { parseBuilderTurn, type BuilderBlock } from "./protocol";

export type PlanBlock = Extract<BuilderBlock, { type: "plan" }>;
export type StepStatus = "done" | "now" | "next";
export type PlanStep = { id: string; state: StepStatus };

/** Session states after Create course was accepted: the plan card no longer offers Create. */
export const CREATED_STATES: ReadonlySet<string> = new Set([
  "creating",
  "create_failed",
  "preview_generating",
  "preview_failed",
  "preview_ready",
  "revising",
  "building",
  "built",
  "build_failed",
]);

/** The plan block of the session's latest turn, if that turn carries one. */
export function planBlockOf(turn: unknown): PlanBlock | null {
  if (!turn) return null;
  const parsed = parseBuilderTurn(turn);
  if (parsed.status !== "supported") return null;
  const block = parsed.turn.blocks.find((b) => b.type === "plan");
  return block?.type === "plan" ? block : null;
}

/** Step states shown on the card. A stale plan puts the outline back at "now" and re-queues the
 * rest; a created course completes Create and starts the lesson 1 preview. */
export function planStepStatus(
  steps: readonly PlanStep[],
  { created, stale }: { created: boolean; stale: boolean },
): PlanStep[] {
  if (stale)
    return steps.map((s, i) => ({
      id: s.id,
      state: i === 0 ? "now" : "next",
    }));
  if (!created) return steps.map((s) => ({ ...s }));
  return steps.map((s) => {
    if (s.id === "create") return { id: s.id, state: "done" };
    if (s.id === "preview") return { id: s.id, state: "now" };
    return { ...s };
  });
}

/** A plan is stale when it no longer matches the saved details: the session left plan_ready,
 * a newer plan revision exists, a confirmed detail changed, or an edit is open or unsaved. */
export function planIsStale(input: {
  block: PlanBlock;
  session: Pick<BuilderSession, "state" | "plan_revision" | "course_id">;
  checkpointsStale: boolean;
  editing: boolean;
  pendingEdits: boolean;
}): boolean {
  const { block, session } = input;
  if (session.course_id || CREATED_STATES.has(session.state)) return false;
  return (
    session.state !== "plan_ready" ||
    block.payload.plan_revision !== session.plan_revision ||
    input.checkpointsStale ||
    input.editing ||
    input.pendingEdits
  );
}

/** The rationale is a short bullet list; show at most three bullets. */
export function whyBullets(rationale: string): string[] {
  return rationale
    .split("\n")
    .map((line) => line.replace(/^\s*[-*•]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 3);
}

export type PlanOutline = {
  plan_id: string;
  plan_revision: number;
  unit_count: number;
  lesson_count: number;
  units: {
    id: string;
    title: string;
    lessons: { id: string; title: string }[];
  }[];
};

export const planPath = (sessionId: string) =>
  `/v1/builder-sessions/${encodeURIComponent(sessionId)}/plan`;

/** The saved outline of the session's current plan. */
export const fetchPlanOutline = (
  request: BuilderSessionRequest,
  sessionId: string,
) => request<PlanOutline>(planPath(sessionId), "GET");

/** Loads the saved outline whenever the plan id changes; null while absent or failing. */
export function usePlanOutline(
  request: BuilderSessionRequest,
  sessionId: string,
  planId: string | null,
): PlanOutline | null {
  const [loaded, setLoaded] = useState<PlanOutline | null>(null);
  useEffect(() => {
    if (!planId) return;
    let live = true;
    fetchPlanOutline(request, sessionId).then(
      (outline) => {
        if (live) setLoaded(outline);
      },
      () => {
        if (live) setLoaded(null);
      },
    );
    return () => {
      live = false;
    };
  }, [request, sessionId, planId]);
  return planId && loaded?.plan_id === planId ? loaded : null;
}

/** Request shape for Create course (CB12 serves it): bound to the saved plan and revision. */
export function createRequest(
  sessionId: string,
  session: Pick<BuilderSession, "revision" | "plan_revision">,
  planId: string,
  actionId: string,
) {
  return {
    path: `/v1/builder-sessions/${encodeURIComponent(sessionId)}/create`,
    method: "POST" as const,
    body: {
      action_id: actionId,
      plan_id: planId,
      plan_revision: session.plan_revision,
    },
    ifMatch: `"${session.revision}"`,
  };
}
