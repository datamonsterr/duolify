import type { BuilderSession } from "./api";
import type { BuilderAction } from "./protocol";

/** The API's refinement chip allowlist, in its canonical order. */
export const REVISION_CHIPS = [
  "short",
  "ex",
  "simple",
  "voice",
  "quiz",
] as const;
export type RevisionChip = (typeof REVISION_CHIPS)[number];
export const MAX_REVISION_TEXT = 2000;

export type RevisionFeedback = { chips: RevisionChip[]; text: string };

/** Chips and free text travel in one request. Null when neither carries anything. */
export function revisionFeedback(
  chips: readonly string[],
  text: string,
): RevisionFeedback | null {
  const picked = REVISION_CHIPS.filter((chip) => chips.includes(chip));
  const body = text.trim().slice(0, MAX_REVISION_TEXT);
  if (picked.length === 0 && body === "") return null;
  return { chips: picked, text: body };
}

/** A revision always refines the head version; the API refuses any other base. */
export const revisionRequest = (
  actionId: string,
  baseVersionId: string,
  feedback: RevisionFeedback,
) => ({
  action_id: actionId,
  base_version_id: baseVersionId,
  feedback,
});

/** Approve names the exact version the learner is looking at and the saved plan. */
export const approveRequest = (
  actionId: string,
  versionId: string,
  planId: string,
) => ({ action_id: actionId, version_id: versionId, plan_id: planId });

/** The newest action of `kind` that targets this version, across every turn. */
function actionFor(
  session: BuilderSession,
  kind: BuilderAction["kind"],
  versionId: string,
): BuilderAction | undefined {
  for (const turn of [...session.turns].reverse())
    for (const block of [...turn.blocks].reverse()) {
      const found = block.actions.find(
        (action) =>
          action.kind === kind && action.target_ids.includes(versionId),
      );
      if (found) return found;
    }
  return undefined;
}
export const revisionActionFor = (session: BuilderSession, versionId: string) =>
  actionFor(session, "request_revision", versionId);
export const approveActionFor = (session: BuilderSession, versionId: string) =>
  actionFor(session, "approve_version", versionId);

/** The guard refused the free text (HTTP 422 `input_blocked`): nothing was created. Returns the
 * words to show, the server's safe response when it sent one, else null for any other error. */
export function blockedFeedbackNote(
  error: unknown,
  fallback: string,
): string | null {
  const e = error as { status?: number; details?: unknown } | null;
  if (e?.status !== 422) return null;
  const d = e.details as { error?: string; safe_response?: unknown } | null;
  if (d?.error !== "input_blocked") return null;
  return typeof d.safe_response === "string" && d.safe_response.trim()
    ? d.safe_response
    : fallback;
}
