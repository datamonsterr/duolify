// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { standaloneValidatorSource } from "../../../../build/ajvStandalone";

describe("builder turn standalone validator", () => {
  const generated = readFileSync(
    new URL("./builderTurn.validator.generated.js", import.meta.url),
    "utf8",
  );

  it("is up to date with the JSON Schema", () => {
    const schema = new URL(
      "../../../../../../services/api/internal/courses/builder_turn.schema.json",
      import.meta.url,
    );
    expect(generated).toBe(standaloneValidatorSource(fileURLToPath(schema)));
  });

  it("is eval-free ESM", () => {
    expect(generated).not.toMatch(/new Function|\beval\(|\brequire\(/);
    expect(generated).toContain("export default validate10");
  });
});
