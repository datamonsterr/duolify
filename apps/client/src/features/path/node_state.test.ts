import { describe, expect, it } from "vitest";
import {
  nodeFocusable,
  nodeIcon,
  nodeKind,
  nodeStatus,
  type NodeContext,
} from "./nodeState";

const base: NodeContext = {
  directPrepare: true,
  tracerEnabled: true,
  online: true,
  saved: false,
  preparing: false,
};

describe("path node kind", () => {
  it.each([
    ["done", {}, "done"],
    ["current", {}, "current"],
    ["locked", {}, "locked"],
    ["ready_to_generate", {}, "ready"],
    ["ready_to_generate", { preparing: true }, "generating"],
    ["generating", {}, "generating"],
    ["generating", { tracerEnabled: false }, "locked"],
    ["ready_to_generate", { problem: "needs-credits" }, "needs-credits"],
    ["ready_to_generate", { problem: "failed" }, "failed"],
    ["current", { online: false }, "offline"],
    ["done", { online: false }, "offline"],
    ["done", { online: false, saved: true }, "done"],
    ["locked", { online: false }, "locked"],
  ] as const)("%s with %j is %s", (state, over, kind) => {
    expect(nodeKind(state, { ...base, ...over })).toBe(kind);
  });
});

describe("path node state text", () => {
  it("names every state in visible text", () => {
    expect(nodeStatus("done", base)).toBe("Completed · Review");
    expect(nodeStatus("current", base)).toBe("Ready to start");
    expect(nodeStatus("ready", base)).toBe("Ready to prepare");
    expect(nodeStatus("generating", base)).toBe("Preparing…");
    expect(nodeStatus("failed", base)).toBe("Preparation failed · Retry");
    expect(nodeStatus("needs-credits", base)).toBe("Needs credits · Top up");
    expect(nodeStatus("offline", base)).toBe(
      "Not saved offline · Connect to open",
    );
    expect(nodeStatus("locked", base)).toBe("Locked");
  });
  it("keeps the old locked text when the tracer is off", () => {
    expect(nodeStatus("ready", { ...base, tracerEnabled: false })).toBe(
      "Locked",
    );
  });
});

describe("path node focus and icon", () => {
  it("only locked, generating and offline nodes are out of the tab order", () => {
    expect(nodeFocusable("locked")).toBe(false);
    expect(nodeFocusable("generating")).toBe(false);
    expect(nodeFocusable("offline")).toBe(false);
    for (const k of [
      "done",
      "current",
      "ready",
      "failed",
      "needs-credits",
    ] as const)
      expect(nodeFocusable(k)).toBe(true);
  });
  it("uses an Icon for each state, never a text glyph", () => {
    expect(nodeIcon.done).toBe("check");
    expect(nodeIcon.current).toBe("play");
    expect(nodeIcon.locked).toBe("lock");
    expect(nodeIcon.generating).toBe("hourglass");
    expect(nodeIcon.offline).toBe("offline");
    expect(nodeIcon.failed).toBe("warning");
    expect(nodeIcon["needs-credits"]).toBe("gem");
  });
});
