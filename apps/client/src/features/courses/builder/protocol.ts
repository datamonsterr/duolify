// Version 1 builder wire contract. Controls come only from the discriminant and action kind.
export type BuilderActionKind =
  | "answer"
  | "edit_checkpoint"
  | "confirm_brief"
  | "retry_plan"
  | "create_course"
  | "select_character"
  | "create_character"
  | "stop_job"
  | "retry_job"
  | "open_preview"
  | "select_version"
  | "request_revision"
  | "approve_version"
  | "change_details";
export type BuilderAction = {
  action_id: string;
  kind:
    | "answer"
    | "edit_checkpoint"
    | "confirm_brief"
    | "retry_plan"
    | "create_course"
    | "select_character"
    | "create_character"
    | "stop_job"
    | "retry_job"
    | "open_preview"
    | "select_version"
    | "request_revision"
    | "approve_version"
    | "change_details";
  expected_session_revision: number;
  target_ids: string[];
};
export type BuilderPayloads = {
  "text.rich": { markdown: string };
  "ask.single": {
    checkpoint_id: string;
    prompt: string;
    options: { id: string; label: string }[];
    allow_other: boolean;
  };
  "ask.multi": {
    checkpoint_id: string;
    prompt: string;
    options: { id: string; label: string }[];
    selected_ids: string[];
    min: number;
    max: number;
  };
  "ask.scale": {
    checkpoint_id: string;
    field: "duration" | "days_per_week" | "lesson_length";
    value: string | number;
    choices?: string[];
    min?: number;
    max?: number;
    step?: number;
    estimate_count: number;
    estimate_policy_version: string;
  };
  "ask.character": {
    checkpoint_id: string;
    character_refs: { id: string; version: number }[];
    selected_id: string | null;
    has_more: boolean;
  };
  "ask.receipt": {
    checkpoint_id: string;
    answer_revision: number;
    summary: string;
    stale: boolean;
  };
  plan: {
    plan_revision: number;
    brief_revision: number;
    outline_ref: string;
    unit_count: number;
    lesson_count: number;
    steps: { id: string; state: "done" | "now" | "next" }[];
    rationale: string;
  };
  "progress.live": {
    job_id: string;
    sequence: number;
    step_id: string;
    completed_count: number;
    total_count: number | null;
    checkpoint_ids: string[];
    can_stop: boolean;
  };
  "confirm.credits": {
    quote_id: string;
    pricing_version: string;
    plan_revision: number;
    preview_version_id: string;
    max_credits: number;
    expires_at: string;
    approval_action_id: string;
  };
  "preview.lesson": {
    course_id: string;
    plan_revision: number;
    version_id: string;
    version_number: number;
    manifest_ref: string;
    slide_count: number;
    duration_ms: number;
    stale: boolean;
  };
  "preview.diff": {
    base_version_id: string;
    version_id: string;
    changes: {
      kind: "added" | "removed" | "changed" | "kept";
      slide_ids: string[];
      summary: string;
    }[];
  };
  "status.error": {
    job_id: string | null;
    reason_code:
      | "unsupported_response"
      | "invalid_response"
      | "unavailable"
      | "timeout"
      | "stopped"
      | "limit_exceeded"
      | "conflict"
      | "insufficient_credits";
    safe_checkpoint_ids: string[];
    retry_action_id: string | null;
    retry_after_seconds: number | null;
  };
  checkpoint: {
    checkpoint_id: string;
    group_id: string;
    answer_revision: number;
    state: "done" | "now" | "next";
    stale: boolean;
    completed_count: number;
    total_count: number;
  };
};
export type BuilderBlock = {
  [K in keyof BuilderPayloads]: {
    block_id: string;
    type: K;
    payload_version: 1;
    payload: BuilderPayloads[K];
    actions: BuilderAction[];
  };
}[keyof BuilderPayloads];
export type BuilderTurn = {
  schema_version: 1;
  session_id: string;
  session_revision: number;
  turn_id: string;
  blocks: BuilderBlock[];
};

import validateShape from "./builderTurn.validator.generated.js";

const shape = validateShape as (value: unknown) => value is BuilderTurn;

export const MAX_BUILDER_TURN_BYTES = 64 * 1024;
const actionKinds: Record<keyof BuilderPayloads, readonly BuilderActionKind[]> =
  {
    "text.rich": [],
    "ask.single": ["answer"],
    "ask.multi": ["answer"],
    "ask.scale": ["answer"],
    "ask.character": ["select_character", "create_character"],
    "ask.receipt": ["edit_checkpoint"],
    plan: ["confirm_brief", "create_course", "change_details", "retry_plan"],
    "progress.live": ["stop_job"],
    "confirm.credits": ["approve_version"],
    "preview.lesson": [
      "open_preview",
      "select_version",
      "request_revision",
      "change_details",
    ],
    "preview.diff": ["open_preview", "select_version", "request_revision"],
    "status.error": ["retry_job", "retry_plan", "change_details"],
    checkpoint: ["edit_checkpoint"],
  };
const confirmationKinds = new Set<BuilderActionKind>([
  "answer",
  "confirm_brief",
  "create_course",
  "approve_version",
  "request_revision",
]);
const unique = (ids: readonly string[]) => new Set(ids).size === ids.length;

function validBuilderDate(text: string): boolean {
  const parts = text
    .slice(0, 19)
    .split(/[^0-9]/)
    .map(Number);
  const [year, month, day, hour, minute, second] = parts;
  const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
  const days =
    month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  const offset = text.endsWith("Z")
    ? [0, 0]
    : text.slice(-5).split(":").map(Number);
  return (
    parts.length === 6 &&
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= days &&
    hour < 24 &&
    minute < 60 &&
    second < 60 &&
    offset[0] < 24 &&
    offset[1] < 60
  );
}

function validPayload(block: BuilderBlock): boolean {
  switch (block.type) {
    case "text.rich": {
      const text = block.payload.markdown;
      // Only the documented Markdown subset. No link/image/reference syntax or raw HTML.
      return (
        !Array.from(text).some(
          (c) => c.charCodeAt(0) < 32 && !"\t\n\r".includes(c),
        ) &&
        !/[<>]|\[[^\]]*\]\s*(?:\(|\[)|^\s*\[[^\]]+\]:|```/m.test(text) &&
        (text.match(/^\s*(?:[-+*]|\d+[.)])\s/gm)?.length ?? 0) <= 5
      );
    }
    case "ask.single":
      return unique(block.payload.options.map((o) => o.id));
    case "ask.multi": {
      const p = block.payload;
      return (
        unique(p.options.map((o) => o.id)) &&
        p.min <= p.max &&
        p.max <= p.options.length &&
        p.selected_ids.length <= p.max &&
        p.selected_ids.every((id) => p.options.some((o) => o.id === id))
      );
    }
    case "ask.scale": {
      const p = block.payload;
      if (p.field === "days_per_week") {
        return (
          Number.isInteger(p.value) &&
          Number(p.value) >= 1 &&
          Number(p.value) <= 7 &&
          p.min === 1 &&
          p.max === 7 &&
          p.step === 1 &&
          p.choices === undefined
        );
      }
      const allowed =
        p.field === "duration"
          ? ["2w", "1m", "3m", "ongoing"]
          : ["3", "5", "10"];
      return (
        typeof p.value === "string" &&
        p.choices !== undefined &&
        unique(p.choices) &&
        p.choices.includes(p.value) &&
        p.choices.every((v) => allowed.includes(v)) &&
        p.min === undefined &&
        p.max === undefined &&
        p.step === undefined
      );
    }
    case "ask.character":
      return (
        unique(block.payload.character_refs.map((r) => r.id)) &&
        block.payload.character_refs.every((r) => r.version > 0)
      );
    case "plan":
      return (
        unique(block.payload.steps.map((s) => s.id)) &&
        block.payload.unit_count > 0 &&
        block.payload.lesson_count > 0
      );
    case "progress.live":
      return (
        (block.payload.total_count === null ||
          block.payload.completed_count <= block.payload.total_count) &&
        (block.payload.can_stop || block.actions.length === 0)
      );
    case "confirm.credits":
      return (
        validBuilderDate(block.payload.expires_at) &&
        block.actions.length === 1 &&
        block.actions[0].kind === "approve_version" &&
        block.actions[0].action_id === block.payload.approval_action_id &&
        block.actions[0].target_ids.includes(
          block.payload.preview_version_id,
        ) &&
        block.actions[0].target_ids.includes(block.payload.quote_id)
      );
    case "status.error":
      return block.payload.retry_action_id === null
        ? !block.actions.some(
            (a) => a.kind === "retry_job" || a.kind === "retry_plan",
          )
        : block.actions.some(
            (a) =>
              a.action_id === block.payload.retry_action_id &&
              (a.kind === "retry_job" || a.kind === "retry_plan"),
          );
    case "checkpoint":
      return block.payload.completed_count <= block.payload.total_count;
    default:
      return true;
  }
}

function validRelationships(turn: BuilderTurn): boolean {
  const ids = new Set<string>([turn.session_id, turn.turn_id]);
  if (ids.size !== 2) return false;
  let interactive = 0;
  for (const block of turn.blocks) {
    if (ids.has(block.block_id) || !validPayload(block)) return false;
    ids.add(block.block_id);
    const input =
      [
        "ask.single",
        "ask.multi",
        "ask.scale",
        "ask.character",
        "confirm.credits",
      ].includes(block.type) ||
      block.actions.some((a) => confirmationKinds.has(a.kind));
    if (input && ++interactive > 1) return false;
    for (const action of block.actions) {
      if (
        ids.has(action.action_id) ||
        action.expected_session_revision !== turn.session_revision ||
        !actionKinds[block.type].includes(action.kind)
      )
        return false;
      const targetKey = [
        "answer",
        "edit_checkpoint",
        "select_character",
        "create_character",
      ].includes(action.kind)
        ? "checkpoint_id"
        : ["stop_job", "retry_job"].includes(action.kind)
          ? "job_id"
          : ["open_preview", "select_version", "request_revision"].includes(
                action.kind,
              )
            ? "version_id"
            : undefined;
      const payload: object = block.payload;
      const target: unknown =
        targetKey === undefined ? undefined : Reflect.get(payload, targetKey);
      if (typeof target === "string" && !action.target_ids.includes(target))
        return false;
      ids.add(action.action_id);
    }
  }
  return true;
}

export type BuilderTurnResult =
  | { status: "supported"; turn: BuilderTurn }
  | {
      status: "unsupported";
      reason_code: "unsupported_response";
      actions: [];
      recovery: ["refresh", "update"];
    };

/** Unknown/malformed data exposes no actions. The caller supplies localized recovery copy. */
export function parseBuilderTurn(value: unknown): BuilderTurnResult {
  try {
    const raw = JSON.stringify(value);
    if (
      raw !== undefined &&
      new TextEncoder().encode(raw).length <= MAX_BUILDER_TURN_BYTES &&
      shape(value) &&
      validRelationships(value)
    ) {
      return { status: "supported", turn: value };
    }
  } catch {
    /* Invalid/cyclic JSON also follows the safe recovery path. */
  }
  return {
    status: "unsupported",
    reason_code: "unsupported_response",
    actions: [],
    recovery: ["refresh", "update"],
  };
}

/** Existing guard limit is in Unicode characters; the transcript limit is in UTF-8 bytes. */
export function validateRevisionFeedback(
  feedback: string,
  guardMaxCharacters: number,
): boolean {
  return (
    Number.isInteger(guardMaxCharacters) &&
    guardMaxCharacters >= 0 &&
    [...feedback].length <= guardMaxCharacters &&
    new TextEncoder().encode(feedback).length <= MAX_BUILDER_TURN_BYTES &&
    !feedback.includes("\0")
  );
}
