import wireTurns from "../../../../../../../services/api/internal/courses/testdata/builder_turns.json";
import { parseBuilderTurn } from "../protocol";
export const turns = wireTurns.map((wire) => {
  const parsed = parseBuilderTurn(wire);
  if (parsed.status !== "supported") throw new Error("Invalid builder fixture");
  return parsed.turn;
});
