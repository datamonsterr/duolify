import { describe, expect, it } from "vitest";
import { parseBuilderTurn, validateRevisionFeedback } from "./protocol";
import turns from "../../../../../../services/api/internal/courses/testdata/builder_turns.json";

type WireTurn = {
  schema_version: number;
  session_id: string;
  session_revision: number;
  turn_id: string;
  blocks: {
    block_id: string;
    type: string;
    payload_version: number;
    payload: Record<string, unknown>;
    actions: {
      action_id: string;
      kind: string;
      expected_session_revision: number;
      target_ids: string[];
    }[];
  }[];
};
const copy = (index = 0): WireTurn => structuredClone(turns[index]);
describe("builder protocol", () => {
  it("accepts exactly the 13 versioned payloads and preserves stable IDs", () => {
    expect(turns).toHaveLength(13);
    turns.forEach((turn) => {
      const parsed = parseBuilderTurn(turn);
      expect(parsed.status).toBe("supported");
      if (parsed.status === "supported") expect(parsed.turn).toEqual(turn);
    });
  });
  it("reject_unknown_block_or_action", () => {
    for (const mutate of [
      (t: ReturnType<typeof copy>) => {
        t.blocks[0].type = "alignment.example";
      },
      (t: ReturnType<typeof copy>) => {
        t.blocks[0].payload_version = 2;
      },
      (t: ReturnType<typeof copy>) => {
        t.schema_version = 2;
      },
      (t: ReturnType<typeof copy>) => {
        t.blocks[0].actions[0].kind = "spend";
      },
    ]) {
      const t = copy(1);
      mutate(t);
      expect(parseBuilderTurn(t)).toEqual({
        status: "unsupported",
        reason_code: "unsupported_response",
        actions: [],
        recovery: ["refresh", "update"],
      });
    }
  });
  it("one_interactive_block_per_turn", () => {
    const t = copy(1);
    const second = copy(2).blocks[0];
    t.blocks.push(second);
    expect(parseBuilderTurn(t).status).toBe("unsupported");
    const passive = copy(7).blocks[0]; // Stop is ancillary.
    t.blocks.splice(1, 1, passive);
    expect(parseBuilderTurn(t).status).toBe("supported");
  });
  it("rejects malformed payloads, duplicate IDs and stale actions", () => {
    const t = copy(1);
    t.blocks[0].actions.push({ ...t.blocks[0].actions[0] });
    expect(parseBuilderTurn(t).status).toBe("unsupported");
    const stale = copy(1);
    stale.blocks[0].actions[0].expected_session_revision++;
    expect(parseBuilderTurn(stale).status).toBe("unsupported");
    expect(
      parseBuilderTurn({ ...copy(), blocks: Array(17).fill(copy().blocks[0]) })
        .status,
    ).toBe("unsupported");
    expect(parseBuilderTurn({ ...copy(), unexpected: true }).status).toBe(
      "unsupported",
    );
  });
  it("rejects unsafe rich text and bounds feedback by bytes and the input guard", () => {
    for (const markdown of [
      "<script>alert(1)</script>",
      "[go](javascript:alert(1))",
      "![embed](https://x)",
      "1. a\n2. b\n3. c\n4. d\n5. e\n6. f",
      "a".repeat(2001),
    ]) {
      const t = copy();
      t.blocks[0].payload = { markdown };
      expect(parseBuilderTurn(t).status).toBe("unsupported");
    }
    expect(validateRevisionFeedback("x".repeat(65536), 100000)).toBe(true);
    expect(validateRevisionFeedback("é".repeat(32769), 100000)).toBe(false);
    expect(validateRevisionFeedback("x".repeat(501), 500)).toBe(false);
  });
});

it("checks payload relationships and required nullable fields", () => {
  for (const [index, key, bad] of [
    [1, "options", [{ id: "one", label: "One" }]],
    [2, "max", 3],
    [2, "selected_ids", ["unknown"]],
    [3, "value", 8],
    [3, "field", "price"],
    [5, "summary", "x".repeat(501)],
    [7, "total_count", 0],
    [8, "approval_action_id", "other-action"],
    [8, "expires_at", "2030-02-30T00:00:00Z"],
    [9, "slide_count", 0],
    [11, "reason_code", "provider leaked secret"],
    [12, "completed_count", 4],
  ] as const) {
    const turn = copy(index);
    turn.blocks[0].payload[key] = bad;
    expect(parseBuilderTurn(turn).status, key).toBe("unsupported");
  }
  const missing = copy(4);
  delete missing.blocks[0].payload.selected_id;
  expect(parseBuilderTurn(missing).status).toBe("unsupported");
  const scale = copy(3);
  scale.blocks[0].payload = {
    checkpoint_id: "cp-schedule",
    field: "duration",
    value: "1m",
    choices: ["2w", "1m", "3m", "ongoing"],
    estimate_count: 14,
    estimate_policy_version: "schedule-v1",
  };
  expect(parseBuilderTurn(scale).status).toBe("supported");
});
