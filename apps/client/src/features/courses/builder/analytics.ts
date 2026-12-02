import { captureBuilderEvent } from "../../../lib/analytics";

/** Client-owned builder events (CB18). API transition outcomes are emitted by the API and are never
 * duplicated here. Every property is an opaque id, an integer count or a closed enum: values that
 * do not match drop the whole event, they are never sanitized. The table mirrors the "client" rows
 * of the course-builder-chat analytics spec; a test keeps them equal. */
export const builderStageIds = [
  "guided",
  "details",
  "plan_create",
  "preview_refine",
] as const;
export type BuilderStageId = (typeof builderStageIds)[number];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Kind = "uuid" | "count" | "stage";
export const builderClientEvents = {
  builder_session_resumed: {
    session_id: "uuid",
    session_revision: "count",
    stage_id: "stage",
  },
  builder_preview_opened: { version_id: "uuid", version_number: "count" },
} as const satisfies Record<string, Record<string, Kind>>;
export type BuilderClientEvent = keyof typeof builderClientEvents;

const valid = (kind: Kind, value: unknown) =>
  kind === "uuid"
    ? typeof value === "string" && uuid.test(value)
    : kind === "count"
      ? typeof value === "number" && Number.isSafeInteger(value) && value >= 0
      : typeof value === "string" &&
        (builderStageIds as readonly string[]).includes(value);

/** The properties an event may carry, or null when any value is not an id, count or enum. */
export function builderEventProperties(
  event: BuilderClientEvent,
  values: Record<string, unknown>,
): Record<string, string | number> | null {
  const schema: Record<string, Kind> = builderClientEvents[event];
  const out: Record<string, string | number> = {};
  for (const [key, kind] of Object.entries(schema)) {
    if (!valid(kind, values[key])) return null;
    out[key] = values[key] as string | number;
  }
  return out;
}

const sent = new Set<string>();
function track(
  event: BuilderClientEvent,
  once: string,
  values: Record<string, unknown>,
) {
  const properties = builderEventProperties(event, values);
  if (!properties || sent.has(once)) return;
  sent.add(once);
  captureBuilderEvent(event, properties);
}

const planCreateStates = [
  "planning",
  "plan_ready",
  "plan_failed",
  "creating",
  "create_failed",
];
const stageOf = (state: string): BuilderStageId =>
  state === "guided"
    ? "guided"
    : state === "details"
      ? "details"
      : planCreateStates.includes(state)
        ? "plan_create"
        : "preview_refine";

/** A returning Learner reloads an existing session. Once per session. */
export function trackBuilderResumed(session: {
  session_id: string;
  revision: number;
  state: string;
}) {
  if (session.revision <= 1) return;
  track("builder_session_resumed", `resumed:${session.session_id}`, {
    session_id: session.session_id,
    session_revision: session.revision,
    stage_id: stageOf(session.state),
  });
}

/** The Learner looks at a version in the Preview panel. Once per version. */
export function trackBuilderPreviewOpened(version: {
  version_id: string;
  version_number: number;
}) {
  track("builder_preview_opened", `opened:${version.version_id}`, {
    version_id: version.version_id,
    version_number: version.version_number,
  });
}

/** Test seam: forget what was already sent. */
export function resetBuilderAnalytics() {
  sent.clear();
}
