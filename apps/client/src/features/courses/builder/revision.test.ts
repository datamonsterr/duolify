import { describe, expect, it } from "vitest";
import {
  blockedFeedbackNote,
  approveRequest,
  revisionActionFor,
  revisionFeedback,
  revisionRequest,
} from "./revision";
import type { BuilderSession } from "./api";

describe("feedback_combines_chips_and_text", () => {
  it("sends allowlisted chips in the server order beside trimmed text", () => {
    expect(revisionFeedback(["ex", "short"], "  Keep it friendly. ")).toEqual({
      chips: ["short", "ex"],
      text: "Keep it friendly.",
    });
  });
  it("accepts chips alone or text alone and refuses an empty request", () => {
    expect(revisionFeedback(["voice"], "")).toEqual({
      chips: ["voice"],
      text: "",
    });
    expect(revisionFeedback([], "Shorter please")).toEqual({
      chips: [],
      text: "Shorter please",
    });
    expect(revisionFeedback([], "   ")).toBeNull();
  });
  it("drops unknown and repeated chips and bounds the text", () => {
    expect(revisionFeedback(["short", "short", "bogus"], "x")?.chips).toEqual([
      "short",
    ]);
    expect(revisionFeedback([], "a".repeat(3000))?.text).toHaveLength(2000);
  });
  it("binds the request to the head version", () => {
    expect(
      revisionRequest("act-1", "v-2", { chips: ["short"], text: "" }),
    ).toEqual({
      action_id: "act-1",
      base_version_id: "v-2",
      feedback: { chips: ["short"], text: "" },
    });
  });
});

describe("approve_names_selected_version", () => {
  it("names the action, the selected version and the saved plan", () => {
    expect(approveRequest("act-9", "v-1", "plan-1")).toEqual({
      action_id: "act-9",
      version_id: "v-1",
      plan_id: "plan-1",
    });
  });
});

describe("revisionActionFor", () => {
  const block = (version: string, kind: string, id: string) => ({
    block_id: id,
    type: "preview.lesson",
    payload_version: 1,
    payload: {},
    actions: [
      {
        action_id: id,
        kind,
        expected_session_revision: 1,
        target_ids: [version],
      },
    ],
  });
  it("finds the newest request_revision action that targets the version", () => {
    const session = {
      turns: [
        { blocks: [block("v-1", "request_revision", "old")] },
        { blocks: [block("v-2", "request_revision", "new")] },
      ],
    } as unknown as BuilderSession;
    expect(revisionActionFor(session, "v-2")?.action_id).toBe("new");
    expect(revisionActionFor(session, "v-1")?.action_id).toBe("old");
    expect(revisionActionFor(session, "v-9")).toBeUndefined();
  });
});

describe("blockedFeedbackNote", () => {
  const blocked = (details: unknown) => ({ status: 422, details });
  it("shows the safe response, else a neutral reword hint", () => {
    expect(
      blockedFeedbackNote(
        blocked({
          error: "input_blocked",
          safe_response: "Let's keep it kind.",
        }),
        "reword",
      ),
    ).toBe("Let's keep it kind.");
    expect(
      blockedFeedbackNote(blocked({ error: "input_blocked" }), "reword"),
    ).toBe("reword");
  });
  it("ignores every other failure", () => {
    expect(blockedFeedbackNote({ status: 409 }, "r")).toBeNull();
    expect(blockedFeedbackNote({ status: 422, details: {} }, "r")).toBeNull();
    expect(blockedFeedbackNote(new Error("x"), "r")).toBeNull();
  });
});
