import { test, expect } from "./accounts-fixture";
import { parseBuilderTurn } from "../src/features/courses/builder/protocol";
import turns from "../../../services/api/internal/courses/testdata/builder_turns.json" with { type: "json" };

// Protocol acceptance only: rendering and session endpoints land in CB04/CB06.
test("builder_structured_turns", async ({ page }) => {
  await page.goto("/courses");
  await expect(page.getByRole("navigation").first()).toBeVisible();
  for (const wire of turns) {
    const result = parseBuilderTurn(JSON.parse(JSON.stringify(wire)));
    expect(result.status).toBe("supported");
    if (result.status === "supported") {
      expect(result.turn.turn_id).toBe(wire.turn_id);
      expect(result.turn.blocks[0].actions.map((a) => a.action_id)).toEqual(
        wire.blocks[0].actions.map((a) => a.action_id),
      );
    }
  }
  const unknown = structuredClone(turns[0]);
  unknown.blocks[0].type = "alignment.example";
  expect(parseBuilderTurn(unknown)).toEqual({
    status: "unsupported",
    reason_code: "unsupported_response",
    actions: [],
    recovery: ["refresh", "update"],
  });
});
