import type { IconName } from "../design/Icon";

/** C4 Learn path node states. `needs-credits` and `failed` come from a prepare attempt, `offline` from the network. */
export type NodeKind =
  | "done"
  | "current"
  | "ready"
  | "generating"
  | "needs-credits"
  | "failed"
  | "offline"
  | "locked";
export type NodeProblem = "needs-credits" | "failed";
export type LessonState =
  "done" | "current" | "locked" | "ready_to_generate" | "generating";
export type NodeContext = {
  directPrepare: boolean;
  tracerEnabled: boolean;
  online: boolean;
  /** The lesson is stored on this device. */
  saved: boolean;
  preparing: boolean;
  problem?: NodeProblem;
};

export function nodeKind(state: LessonState, ctx: NodeContext): NodeKind {
  if (state === "done" || state === "current") {
    if (!ctx.online && !ctx.saved) return "offline";
    return state;
  }
  if (state === "ready_to_generate") {
    if (ctx.problem) return ctx.problem;
    return ctx.preparing ? "generating" : "ready";
  }
  if (state === "generating")
    return ctx.tracerEnabled ? "generating" : "locked";
  return "locked";
}

export const nodeIcon: Record<NodeKind, IconName> = {
  done: "check",
  current: "play",
  ready: "play",
  generating: "hourglass",
  "needs-credits": "gem",
  failed: "warning",
  offline: "offline",
  locked: "lock",
};

/** Locked, generating and offline nodes are plain text: nothing to activate, so not in the tab order. */
export function nodeFocusable(kind: NodeKind) {
  return !(kind === "locked" || kind === "generating" || kind === "offline");
}

/** Visible state text under the title; the node icon never carries state alone. */
export function nodeStatus(kind: NodeKind, ctx: NodeContext): string {
  switch (kind) {
    case "done":
      return "Completed · Review";
    case "current":
      return "Ready to start";
    case "ready":
      return ctx.tracerEnabled ? "Ready to prepare" : "Locked";
    case "generating":
      return "Preparing…";
    case "failed":
      return "Preparation failed · Retry";
    case "needs-credits":
      return "Needs credits · Top up";
    case "offline":
      return "Not saved offline · Connect to open";
    case "locked":
      return "Locked";
  }
}
