// Writes (or with --check, verifies) the standalone Ajv validators the client imports.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { standaloneValidatorSource } from "../build/ajvStandalone.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const validators = [
  {
    schema: "../../services/api/internal/courses/builder_turn.schema.json",
    out: "src/features/courses/builder/builderTurn.validator.generated.js",
  },
];

let stale = false;
for (const { schema, out } of validators) {
  const source = standaloneValidatorSource(path.resolve(root, schema));
  const target = path.resolve(root, out);
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(target, "utf8");
    } catch {
      // Missing file counts as stale.
    }
    if (current !== source) {
      console.error(`${out} is stale: run node scripts/generate-validators.ts`);
      stale = true;
    }
  } else {
    writeFileSync(target, source);
  }
}
process.exit(stale ? 1 : 0);
