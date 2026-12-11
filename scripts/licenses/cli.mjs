#!/usr/bin/env node
// Usage:
//   node scripts/licenses/cli.mjs fetch [--force]    install every platform variant of the pnpm lockfile
//                                                    (--force relinks an existing node_modules that lacks them)
//   node scripts/licenses/cli.mjs inventory          (local) read every package on disk, write licenses/inventory.json + texts/blobs.json
//   node scripts/licenses/cli.mjs check [--live]     verify the snapshot against the lockfiles, then apply the policy (--live: read disk)
//   node scripts/licenses/cli.mjs notices [--check]  write (or verify) apps/client/public/open-source-notices.html from the snapshot
// Test hook: --world <file.json> reads a prepared world instead of running the collectors. A world is
// { inventory, problems?, derivedGrammars?, cargoManifests?, goMods?, dockerfiles? }, or just an inventory array.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { collectAll, lockPlatforms, studioVendorEntries } from "./collect.mjs";
import { buildSnapshot, worldFromSnapshot, writeSnapshot } from "./snapshot.mjs";
import { checkDockerGoInstalls, checkGrammars, checkInventory, checkMplIntegrity, renderNotices } from "./lib.mjs";

export const NOTICES_PATH = "apps/client/public/open-source-notices.html";

const readJson = (root, rel) => JSON.parse(readFileSync(join(root, rel), "utf8"));

function normaliseWorld(w) {
  const world = Array.isArray(w) ? { inventory: w } : w;
  return { problems: [], derivedGrammars: [], cargoManifests: [], goMods: [], dockerfiles: [], ...world };
}

async function loadWorld(root, policy, args) {
  const i = args.indexOf("--world");
  if (i >= 0) return normaliseWorld(JSON.parse(readFileSync(args[i + 1], "utf8")));
  const world = normaliseWorld(args.includes("--live") ? await collectAll(root, policy) : worldFromSnapshot(root, policy));
  const vendors = studioVendorEntries(root);
  world.inventory.push(...vendors.entries);
  world.problems.push(...vendors.problems);
  return world;
}

export function canonicalTexts(root) {
  const dir = join(root, "licenses/texts");
  const out = {};
  if (existsSync(dir)) for (const f of readdirSync(dir).sort()) if (f.endsWith(".txt")) out[f.slice(0, -4)] = readFileSync(join(dir, f), "utf8");
  return out;
}

export function runCheck(world, policy, grammars) {
  const w = normaliseWorld(world);
  const { violations, policyErrors, staleOverrides, results } = checkInventory(w.inventory, policy);
  const mpl = checkMplIntegrity(w.inventory, w, policy);
  const docker = checkDockerGoInstalls(w.dockerfiles, policy.goImages ?? []);
  const grammarViolations = checkGrammars(grammars, w.derivedGrammars);
  const lines = [];
  for (const e of policyErrors) lines.push(`policy error: ${e}`);
  for (const e of w.problems) lines.push(`FAIL ${e}`);
  for (const e of docker) lines.push(`FAIL ${e}`);
  for (const v of [...violations, ...mpl]) lines.push(`FAIL ${v.ecosystem}/${v.area} ${v.name}@${v.version} [${v.license}]: ${v.reason}`);
  for (const v of grammarViolations) lines.push(`FAIL grammar ${v.name} [${v.license}]: ${v.reason}`);
  for (const o of staleOverrides) lines.push(`warning: policy entry for ${o.ecosystem}/${o.name}@${o.version} matches no package`);
  const failed = policyErrors.length + w.problems.length + docker.length + violations.length + mpl.length + grammarViolations.length;
  lines.push(
    failed
      ? `licence check failed: ${violations.length + mpl.length} package, ${grammarViolations.length} grammar, ${policyErrors.length + w.problems.length + docker.length} policy/discovery problem(s)`
      : `licence check ok: ${results.length} packages, ${(grammars.grammars ?? []).length + w.derivedGrammars.length} grammars`,
  );
  return { failed, text: lines.join("\n") };
}

export function buildNotices(world, policy, texts, grammars) {
  const w = normaliseWorld(world);
  const all = [...(grammars.grammars ?? []), ...w.derivedGrammars];
  return renderNotices(w.inventory, policy, { texts, grammars: all });
}

export async function main(argv, root = resolve(process.env.LICENSES_ROOT ?? ".")) {
  const [cmd, ...args] = argv;
  const policy = readJson(root, "licenses/policy.json");
  const grammars = readJson(root, "licenses/grammars.json");
  if (cmd === "fetch") {
    const p = lockPlatforms(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"));
    const list = (k) => ["current", ...p[k]].join(",");
    execFileSync("pnpm", ["install", "--frozen-lockfile", "--ignore-scripts", ...(args.includes("--force") ? ["--force"] : []), "--os", list("os"), "--cpu", list("cpu"), "--libc", list("libc")], {
      cwd: root,
      stdio: "inherit",
    });
    return 0;
  }
  if (cmd === "inventory") {
    const world = normaliseWorld(await collectAll(root, policy));
    if (world.problems.length) {
      console.error(`cannot write the snapshot:\n${world.problems.map((p) => `  ${p}`).join("\n")}`);
      return 1;
    }
    writeSnapshot(root, buildSnapshot(world, root, policy));
    console.log(`wrote licenses/inventory.json (${world.inventory.length} entries)`);
    const vendors = studioVendorEntries(root);
    const { failed, text } = runCheck({ ...world, inventory: [...world.inventory, ...vendors.entries], problems: [...world.problems, ...vendors.problems] }, policy, grammars);
    console.log(text);
    return failed ? 1 : 0;
  }
  if (cmd === "check") {
    const { failed, text } = runCheck(await loadWorld(root, policy, args), policy, grammars);
    console.log(text);
    return failed ? 1 : 0;
  }
  if (cmd === "notices") {
    let page;
    try {
      page = buildNotices(await loadWorld(root, policy, args), policy, canonicalTexts(root), grammars);
    } catch (e) {
      console.error(`cannot generate notices: ${e.message}`);
      return 1;
    }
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
  console.error("usage: cli.mjs fetch | inventory | check [--live] | notices [--check] [--world file]");
  return 2;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(self)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
