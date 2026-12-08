// Committed inventory snapshot. `licenses:inventory` (local, needs every package on disk) writes
// licenses/inventory.json and licenses/texts/blobs.json; CI only verifies that the snapshot still matches the
// lockfiles and applies the policy to it, so no package install is needed there.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cargoSurvey, goImportGraph, goSurvey, goVersionFromMod, npmPlan, parseCargoLock, scanClientSources } from "./collect.mjs";
import { cmp, deriveGrammars } from "./lib.mjs";

export const SNAPSHOT_PATH = "licenses/inventory.json";
export const BLOBS_PATH = "licenses/texts/blobs.json";
const SCHEMA = 1;
const HINT = "run `mise run licenses:fetch && mise run licenses:inventory` and commit licenses/";

export const sha256 = (t) => createHash("sha256").update(t).digest("hex");

/** Hashes of everything outside pnpm-lock.yaml that decides which packages ship. */
export function fingerprints(root, policy) {
  const cargo = {};
  for (const dir of Object.keys(policy.cargoRoots).sort()) {
    const lines = parseCargoLock(readFileSync(join(root, dir, "Cargo.lock"), "utf8")).map((p) => `${p.name}@${p.version} ${p.source} ${p.checksum}`);
    cargo[dir] = sha256(lines.sort(cmp).join("\n"));
  }
  const api = join(root, "services/api");
  const sum = readFileSync(join(api, "go.sum"), "utf8").split("\n").filter(Boolean).sort(cmp).join("\n");
  return {
    cargo,
    go: {
      sum: sha256(sum),
      imports: sha256(JSON.stringify(goImportGraph(root))),
      images: sha256(JSON.stringify(policy.goImages ?? [])),
      directive: goVersionFromMod(readFileSync(join(api, "go.mod"), "utf8")),
    },
  };
}

const identity = (e) => [e.ecosystem, e.area, e.kind, e.name, e.version, e.source].join("\0");

/** Strip host paths, replace texts by digests. Returns { snapshot, blobs }. */
export function buildSnapshot(world, root, policy, locks = fingerprints(root, policy)) {
  const blobs = {};
  const ref = (t) => {
    const digest = sha256(t.text);
    blobs[digest] = t.text;
    return { file: t.file, digest };
  };
  const entries = world.inventory
    .map(({ dir, licenseTexts, notices, ...e }) => ({ ...e, licenseTexts: (licenseTexts ?? []).map(ref), notices: (notices ?? []).map(ref) }))
    .sort((a, b) => cmp(identity(a), identity(b)));
  const sorted = Object.fromEntries(Object.keys(blobs).sort().map((k) => [k, blobs[k]]));
  return {
    snapshot: { schema: SCHEMA, locks, grammarMeta: world.grammarInputs?.meta ?? null, entries },
    blobs: sorted,
  };
}

export function writeSnapshot(root, { snapshot, blobs }) {
  writeFileSync(join(root, SNAPSHOT_PATH), `${JSON.stringify(snapshot, null, 1)}\n`);
  writeFileSync(join(root, BLOBS_PATH), `${JSON.stringify(blobs, null, 1)}\n`);
}

export function readSnapshot(root) {
  const p = join(root, SNAPSHOT_PATH);
  if (!existsSync(p)) return null;
  return { snapshot: JSON.parse(readFileSync(p, "utf8")), blobs: JSON.parse(readFileSync(join(root, BLOBS_PATH), "utf8")) };
}

const diff = (label, expected, actual) => {
  const e = new Set(expected);
  const a = new Set(actual);
  const missing = [...e].filter((x) => !a.has(x));
  const extra = [...a].filter((x) => !e.has(x));
  if (!missing.length && !extra.length) return [];
  const show = (l) => l.slice(0, 3).map((x) => x.replace(/\0/g, " ")).join("; ") + (l.length > 3 ? `; ... (${l.length})` : "");
  return [`${label} drifted from the lockfile (${missing.length} in the lockfile only: ${show(missing) || "-"}; ${extra.length} in the snapshot only: ${show(extra) || "-"}); ${HINT}`];
};

/** Problems when the snapshot no longer matches the lockfiles, policy areas or declared image binaries. */
export function verifySnapshot(snapshot, root, policy, lockText, live = fingerprints(root, policy)) {
  if (snapshot.schema !== SCHEMA) return [`${SNAPSHOT_PATH} has schema ${snapshot.schema}, expected ${SCHEMA}; ${HINT}`];
  const { plan, problems } = npmPlan(lockText, policy);
  const key = (e) => [e.area, e.scope, e.kind, e.name, e.version, e.integrity].join("\0");
  const out = [...problems];
  out.push(...diff("npm packages", plan.map(key), snapshot.entries.filter((e) => e.ecosystem === "npm").map(key)));
  for (const dir of Object.keys(policy.cargoRoots)) {
    if (live.cargo[dir] !== snapshot.locks?.cargo?.[dir]) out.push(`${dir}/Cargo.lock changed since the snapshot; ${HINT}`);
  }
  for (const k of Object.keys(live.go)) {
    if (live.go[k] !== snapshot.locks?.go?.[k]) {
      const what = { sum: "services/api/go.sum", imports: "the third-party modules the Go binaries import", images: "policy.goImages", directive: "the go directive of go.mod" }[k];
      out.push(`${what} changed since the snapshot; ${HINT}`);
    }
  }
  const areas = new Set(snapshot.entries.filter((e) => e.ecosystem === "cargo").map((e) => e.area));
  for (const a of areas) if (!(a in policy.cargoRoots)) out.push(`snapshot has Cargo root ${a} that policy.cargoRoots no longer lists; ${HINT}`);
  return out;
}

/** The inventory with texts resolved from blobs. Throws when a digest is missing. */
export function hydrate(snapshot, blobs) {
  const text = (r) => {
    if (!(r.digest in blobs)) throw new Error(`licenses/texts/blobs.json lacks ${r.digest} (${r.file}); ${HINT}`);
    return { file: r.file, text: blobs[r.digest] };
  };
  return snapshot.entries.map((e) => ({ ...e, licenseTexts: e.licenseTexts.map(text), notices: e.notices.map(text) }));
}

/** World for the CI check: snapshot data plus the cheap live facts (manifests, go.mod, Dockerfiles, sources). */
export function worldFromSnapshot(root, policy) {
  const stored = readSnapshot(root);
  if (!stored) return { inventory: [], problems: [`${SNAPSHOT_PATH} is missing; ${HINT}`] };
  const { snapshot, blobs } = stored;
  const lockText = readFileSync(join(root, "pnpm-lock.yaml"), "utf8");
  const cargo = cargoSurvey(root, policy);
  const go = goSurvey(root);
  const inventory = hydrate(snapshot, blobs);
  const packages = [...new Set(inventory.filter((e) => e.scope === "client").map((e) => e.name))];
  const grammars = deriveGrammars({ packages, meta: snapshot.grammarMeta, ...scanClientSources(root) });
  return {
    inventory,
    problems: [...verifySnapshot(snapshot, root, policy, lockText), ...cargo.problems, ...go.problems, ...grammars.errors],
    derivedGrammars: grammars.grammars,
    cargoManifests: cargo.cargoManifests,
    goMods: go.goMods,
    dockerfiles: go.dockerfiles,
  };
}
