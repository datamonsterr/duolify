#!/usr/bin/env node
// Usage:
//   node scripts/licenses/cli.mjs check              licence + grammar policy over the real lockfiles
//   node scripts/licenses/cli.mjs notices [--check]  write (or verify) apps/client/public/open-source-notices.html
// Test hook: --inventory <file.json> reads a prepared inventory instead of running the collectors.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { collectAll } from "./collect.mjs";
import { checkGrammars, checkInventory, renderNotices } from "./lib.mjs";

const root = resolve(process.env.LICENSES_ROOT ?? ".");
export const NOTICES_PATH = "apps/client/public/open-source-notices.html";

const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));

function loadInventory(args) {
  const i = args.indexOf("--inventory");
  return i >= 0 ? JSON.parse(readFileSync(args[i + 1], "utf8")) : collectAll(root);
}

export function runCheck(inventory, policy, grammars) {
  const { violations, policyErrors, staleOverrides, results } = checkInventory(inventory, policy);
  const grammarViolations = checkGrammars(grammars);
  const lines = [];
  for (const e of policyErrors) lines.push(`policy error: ${e}`);
  for (const v of violations) lines.push(`FAIL ${v.ecosystem}/${v.area} ${v.name}@${v.version} [${v.license}]: ${v.reason}`);
  for (const v of grammarViolations) lines.push(`FAIL grammar ${v.name} [${v.license}]: ${v.reason}`);
  for (const o of staleOverrides) lines.push(`warning: override for ${o.ecosystem}/${o.name} matches no package`);
  const failed = policyErrors.length + violations.length + grammarViolations.length;
  lines.push(
    failed
      ? `licence check failed: ${violations.length} package, ${grammarViolations.length} grammar, ${policyErrors.length} policy problem(s)`
      : `licence check ok: ${results.length} packages, ${(grammars.grammars ?? []).length} grammars`,
  );
  return { failed, text: lines.join("\n") };
}

function main(argv) {
  const [cmd, ...args] = argv;
  const policy = readJson("licenses/policy.json");
  if (cmd === "check") {
    const { failed, text } = runCheck(loadInventory(args), policy, readJson("licenses/grammars.json"));
    console.log(text);
    return failed ? 1 : 0;
  }
  if (cmd === "notices") {
    const page = renderNotices(loadInventory(args), policy);
    const target = join(root, NOTICES_PATH);
    if (args.includes("--check")) {
      if (!existsSync(target) || readFileSync(target, "utf8") !== page) {
        console.error(`${NOTICES_PATH} is stale: run \`mise run licenses:notices\` and commit the result`);
        return 1;
      }
      console.log(`${NOTICES_PATH} is up to date`);
      return 0;
    }
    writeFileSync(target, page);
    console.log(`wrote ${NOTICES_PATH} (${page.length} bytes)`);
    return 0;
  }
  console.error("usage: cli.mjs check | notices [--check] [--inventory file]");
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exit(main(process.argv.slice(2)));
