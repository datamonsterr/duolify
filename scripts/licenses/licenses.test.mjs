import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  cargoEntries, declaredLicense, goEntries, goVersionFromMod, lockImporters, lockPackages, lockPlatforms, studioVendorEntries,
  mergeGo, npmFromLock, parseLockGraph, readGrammarMeta, readTexts, reach,
} from "./collect.mjs";
import {
  checkDockerGoInstalls, checkGrammars, checkInventory, checkMplIntegrity, chooseLicense, cmp, deriveGrammars, detectLicense,
  evaluateEntry, extractCopyright, mergeInventory, normaliseExpression, parseExpression, renderNotices, undeclaredCargoRoots,
  undeclaredImporters, validatePolicy,
} from "./lib.mjs";
import { buildNotices, canonicalTexts, runCheck } from "./cli.mjs";
import { buildSnapshot, hydrate, readSnapshot, sha256, verifySnapshot } from "./snapshot.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const json = (p) => JSON.parse(readFileSync(here(p), "utf8"));
const policy = json("../../licenses/policy.json");
const realGrammars = json("../../licenses/grammars.json");
const fakeInternalOverride = {
  ecosystem: "go", name: "example.com/internal-tool", version: "v1.0.0", license: "AGPL-3.0",
  internalOnly: true, binaries: ["fixture-internal-binary"], reviewed: "2026-12-08",
  reason: "synthetic fixture for internal-only override coverage",
};
const internalPolicy = { ...policy, overrides: [...policy.overrides, fakeInternalOverride] };
const REG = "registry+https://github.com/rust-lang/crates.io-index";
const entry = (license, scope = "client", extra = {}) => ({
  ecosystem: "npm", area: "client", scope, kind: "prod", source: "npm", name: "pkg", version: "1.0.0", license,
  licenseSource: "declared", licenseTexts: [], notices: [], ...extra,
});
const crate = (name, version, license, extra = {}) =>
  entry(license, "server", { ecosystem: "cargo", area: "engine", name, version, source: REG, ...extra });
const fakeInternal = (binaries) => ({
  ecosystem: "go", area: "api", scope: "server", kind: "prod", source: "go", name: "example.com/internal-tool",
  version: "v1.0.0", license: "AGPL-3.0", licenseSource: "detected", binaries, licenseTexts: [], notices: [],
});
const choose = (expr, scope = "client") => chooseLicense(parseExpression(normaliseExpression(expr, policy.aliases)), policy, scope);
const MIT_TEXT = "MIT License\n\nCopyright (c) 2020 Ada\n\nPermission is hereby granted, free of charge, to any person obtaining a copy";

// ---------- SPDX ----------

test("allowlist passes permissive licences", () => {
  for (const l of ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "Unlicense", "Zlib", "CC0-1.0", "Unicode-3.0", "BlueOak-1.0.0", "Python-2.0"]) {
    assert.deepEqual(choose(l), [l], l);
  }
});

test("X OR Y passes on any allowed choice and records it", () => {
  assert.deepEqual(choose("(MPL-2.0 OR Apache-2.0)"), ["Apache-2.0"]);
  assert.deepEqual(choose("MIT OR LGPL-3.0-or-later"), ["MIT"]);
  assert.deepEqual(choose("MIT/Apache-2.0"), ["MIT"]);
  assert.deepEqual(choose("Apache-2.0 WITH LLVM-exception OR Apache-2.0 OR MIT"), ["MIT"]);
});

test("X AND Y needs every term allowed", () => {
  assert.deepEqual(choose("MIT AND BSD-3-Clause"), ["MIT", "BSD-3-Clause"]);
  assert.equal(choose("MIT AND GPL-3.0-only"), null);
  assert.deepEqual(choose("(MIT OR Apache-2.0) AND Unicode-3.0"), ["MIT", "Unicode-3.0"]);
});

test("malformed SPDX expressions and unknown WITH exceptions are rejected", () => {
  for (const bad of ["MIT OR )", "MIT OR AND", "MIT AND", "(MIT", "MIT)", "OR MIT", "MIT WITH", "MIT mit", "mit or apache-2.0 or", "MIT OR OR Apache-2.0", "()"]) {
    assert.throws(() => parseExpression(normaliseExpression(bad)), /invalid licence expression/, bad);
    assert.equal(evaluateEntry(entry(bad), policy).ok, false, bad);
  }
  assert.equal(evaluateEntry(entry("Apache-2.0 WITH Bogus-exception"), policy).ok, false);
  assert.match(evaluateEntry(entry("Apache-2.0 WITH Bogus-exception"), policy).reason, /exception/);
  assert.equal(evaluateEntry(entry("Apache-2.0 WITH LLVM-exception"), policy).ok, true);
});

test("GPL, AGPL and LGPL only licences fail", () => {
  for (const l of ["GPL-3.0-only", "GPL-2.0", "AGPL-3.0-or-later", "LGPL-2.1-only", "EPL-2.0 OR GPL-3.0-or-later"]) {
    assert.equal(evaluateEntry(entry(l), policy).ok, false, l);
  }
});

test("MPL-2.0 and EPL-2.0 are server side only", () => {
  assert.equal(evaluateEntry(entry("MPL-2.0", "client"), policy).ok, false);
  assert.match(evaluateEntry(entry("MPL-2.0", "client"), policy).reason, /server side only/);
  assert.equal(evaluateEntry(entry("MPL-2.0", "server"), policy).ok, true);
  assert.equal(evaluateEntry(entry("EPL-2.0", "server"), policy).ok, true);
  assert.equal(evaluateEntry(entry("EPL-2.0 OR GPL-3.0-or-later", "client"), policy).ok, false);
  assert.equal(evaluateEntry(entry("EPL-2.0 OR GPL-3.0-or-later", "server"), policy).chosen, "EPL-2.0");
});

// ---------- overrides ----------

const reviewed = (extra = {}) => ({
  ...policy,
  overrides: [{ ecosystem: "npm", name: "pkg", version: "1.0.0", license: "MIT", reason: "LICENSE file read by hand", reviewed: "2026-12-08", ...extra }],
});

test("no declared licence fails unless a version-bound reviewed override exists", () => {
  for (const l of ["NOASSERTION", "UNKNOWN", "", "UNLICENSED"]) assert.equal(evaluateEntry(entry(l, "client", { licenseSource: "none" }), policy).ok, false, l);
  assert.equal(evaluateEntry(entry("not-a-licence"), policy).ok, false);
  const none = entry("NOASSERTION", "client", { licenseSource: "none" });
  const r = evaluateEntry(none, reviewed());
  assert.equal(r.ok, true);
  assert.equal(r.overridden, true);
  assert.equal(evaluateEntry({ ...none, version: "2.0.0" }, reviewed()).ok, false, "other version is not covered");
});

test("overrides need version, reason and review date", () => {
  const bad = { ...policy, overrides: [{ ecosystem: "npm", name: "x", license: "MIT" }] };
  assert.equal(validatePolicy(bad).length, 3);
  assert.equal(validatePolicy(policy).length, 0);
});

test("an override can never clear a declared GPL-family-only licence", () => {
  const r = evaluateEntry(entry("GPL-3.0-only"), reviewed());
  assert.equal(r.ok, false);
  assert.match(r.reason, /GPL-family only/);
  assert.equal(evaluateEntry(entry("MIT OR GPL-3.0-only"), policy).ok, true);
});

test("pnpm style inference is not evidence: a package.json without a licence field is NOASSERTION", () => {
  assert.equal(declaredLicense({ name: "x" }), null);
  assert.equal(declaredLicense({ license: "MIT" }), "MIT");
  assert.equal(declaredLicense({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] }), "MIT OR Apache-2.0");
  const lock = readFileSync(here("../../licenses/test-fixtures/pnpm-lock.yaml"), "utf8");
  const { entries } = npmFromLock(lock, { ...policy, importers: { ".": "server", "apps/client": "client", "tools/new": "server" } }, () => "/p", () => ({ licenseTexts: [], notices: [] }), () => ({ name: "inferred" }));
  const e = entries.find((x) => x.name === "react");
  assert.equal(e.license, "NOASSERTION");
  assert.equal(evaluateEntry(e, policy).ok, false);
});

// ---------- generic internal and binary-scoped overrides ----------

test("internal-only override accepts its named binary and rejects leaks and other versions", () => {
  const ok = evaluateEntry(fakeInternal(["fixture-internal-binary"]), internalPolicy);
  assert.equal(ok.ok, true);
  assert.equal(ok.internal, true);
  for (const leaked of [["api", "fixture-internal-binary"], ["api"], ["fixture-internal-binary", "age"], []]) {
    const { failed, text } = runCheck([fakeInternal(leaked)], internalPolicy, realGrammars);
    assert.equal(failed, 1, leaked.join());
    assert.match(text, /leaks into/);
  }
  assert.equal(runCheck([{ ...fakeInternal(["fixture-internal-binary"]), version: "v1.0.1" }], internalPolicy, realGrammars).failed, 1, "bound to the version");
});

test("binaries-scoped override rejects modules linked into other binaries", () => {
  const override = { ...fakeInternalOverride, name: "example.com/scoped-tool", internalOnly: false, license: "MIT", binaries: ["fixture-internal-binary"] };
  const scopedPolicy = { ...policy, overrides: [...policy.overrides, override] };
  const scopedEntry = (binaries) => ({ ...fakeInternal(binaries), name: "example.com/scoped-tool" });
  assert.equal(evaluateEntry(scopedEntry(["fixture-internal-binary"]), scopedPolicy).ok, true);
  const leaked = evaluateEntry(scopedEntry(["fixture-internal-binary", "api"]), scopedPolicy);
  assert.equal(leaked.ok, false);
  assert.match(leaked.reason, /scoped to fixture-internal-binary/);
});

test("internal-only overrides require a binary scope", () => {
  const invalid = { ...policy, overrides: [{ ...fakeInternalOverride, binaries: [] }] };
  assert.equal(validatePolicy(invalid).length, 1);
});

// ---------- owner decision 2a: MPL in the Tauri app ----------

test("the four reviewed MPL crates pass in the client, others and other versions do not", () => {
  const tauri = (name, version) => crate(name, version, "MPL-2.0", { scope: "client", area: "apps/client/src-tauri" });
  for (const [n, v] of [["selectors", "0.41.0"], ["cssparser", "0.38.0"], ["dtoa-short", "0.3.5"], ["option-ext", "0.2.0"]]) {
    assert.equal(evaluateEntry(tauri(n, v), policy).ok, true, n);
  }
  assert.equal(evaluateEntry(tauri("selectors", "0.42.0"), policy).ok, false);
  assert.equal(evaluateEntry(tauri("other-mpl", "1.0.0"), policy).ok, false);
});

test("fixture: [patch] / [replace] of an MPL crate in any manifest fails", () => {
  const inv = [crate("selectors", "0.41.0", "MPL-2.0", { scope: "client" })];
  const clean = [{ path: "a/Cargo.toml", text: '[package]\nname = "a"\n[dependencies]\nselectors = "0.41"\n' }];
  assert.deepEqual(checkMplIntegrity(inv, { cargoManifests: clean }, policy), []);
  for (const text of [
    '[workspace]\n[patch.crates-io]\nselectors = { path = "../selectors" }\n',
    '[patch.crates-io]\nselectors = { git = "https://example.com/selectors" }\n',
    '[replace]\n"selectors:0.41.0" = { path = "x" }\n',
  ]) {
    const v = checkMplIntegrity(inv, { cargoManifests: [{ path: "b/Cargo.toml", text }] }, policy);
    assert.equal(v.length, 1, text);
    assert.match(v[0].reason, /patch|replace/);
  }
  // a patch of an unrelated crate is fine
  assert.deepEqual(checkMplIntegrity(inv, { cargoManifests: [{ path: "b/Cargo.toml", text: '[patch.crates-io]\nserde = { path = "x" }\n' }] }, policy), []);
});

test("fixture: MPL crates from path or git sources, or vendored as a tracked crate, fail", () => {
  for (const source of ["path", "git+https://example.com/selectors#abc", undefined]) {
    const v = checkMplIntegrity([crate("selectors", "0.41.0", "MPL-2.0", { source })], {}, policy);
    assert.equal(v.length, 1, String(source));
  }
  const vendored = [{ path: "vendor/selectors/Cargo.toml", text: '[package]\nname = "selectors"\nversion = "0.41.0"\n' }];
  const v = checkMplIntegrity([crate("selectors", "0.41.0", "MPL-2.0")], { cargoManifests: vendored }, policy);
  assert.equal(v.length, 1);
  assert.match(v[0].reason, /vendored/);
  const goMod = { path: "services/api/go.mod", text: "module x\nreplace github.com/riverqueue/river => ../river\n" };
  const river = { ecosystem: "go", area: "api", scope: "server", kind: "prod", source: "go", name: "github.com/riverqueue/river", version: "v1", license: "MPL-2.0", licenseSource: "detected", binaries: ["api"] };
  assert.equal(checkMplIntegrity([river], { goMods: [goMod] }, policy).length, 1);
  assert.equal(checkMplIntegrity([river], { goMods: [{ path: "go.mod", text: "module x\n" }] }, policy).length, 0);
});

// ---------- fixtures: package sets ----------

test("fixture: package set with a GPL dependency fails the check", () => {
  const { failed, text } = runCheck(json("../../licenses/test-fixtures/gpl.json"), policy, realGrammars);
  assert.equal(failed, 4);
  assert.match(text, /FAIL npm\/client gpl-widget@2\.0\.0 \[GPL-3\.0-or-later\]: copyleft/);
  assert.match(text, /FAIL npm\/client elkjs/);
  assert.match(text, /FAIL cargo\/engine lgpl-only/);
  assert.match(text, /FAIL go\/api example\.com\/mystery@.*no declared licence/);
});

test("fixture: clean package set passes", () => {
  const { failed, text } = runCheck(json("../../licenses/test-fixtures/clean.ok.json"), policy, realGrammars);
  assert.equal(failed, 0, text);
  assert.match(text, /licence check ok: 4 packages/);
});

// ---------- grammars ----------

test("fixture: GPL, MPL and NOASSERTION declared grammars fail, MIT/Apache pass", () => {
  const v = checkGrammars(json("../../licenses/test-fixtures/grammars-gpl.json"));
  assert.deepEqual(v.map((x) => x.name), ["racket", "nginx", "sql-ish", "mystery"]);
  assert.deepEqual(checkGrammars(json("../../licenses/test-fixtures/grammars-clean.json")), []);
  assert.deepEqual(checkGrammars(realGrammars), []);
});

test("the five GPL-3.0 grammars named in design.md all fail", () => {
  const g = { allow: ["MIT"], grammars: ["ada", "gnuplot", "nginx", "org", "racket"].map((name) => ({ name, license: "GPL-3.0" })) };
  assert.equal(checkGrammars(g).length, 5);
});

test("fixture: bundling shiki with an empty declared list fails on racket and ada", () => {
  const inputs = json("../../licenses/test-fixtures/grammar-inputs-racket.json");
  const { grammars, errors } = deriveGrammars(inputs);
  assert.deepEqual(errors, []);
  const world = { inventory: [], derivedGrammars: grammars };
  const { failed, text } = runCheck(world, policy, realGrammars);
  assert.equal(failed, 2);
  assert.match(text, /FAIL grammar racket \[GPL-3\.0\]/);
  assert.match(text, /FAIL grammar ada/);
});

test("importing only MIT grammars passes; a bare shiki import or no import bundles all", () => {
  const base = json("../../licenses/test-fixtures/grammar-inputs-racket.json");
  const only = deriveGrammars({ ...base, imports: ["shiki/langs/typescript.mjs"] });
  assert.deepEqual(only.grammars.map((g) => g.name), ["typescript"]);
  assert.equal(checkGrammars(realGrammars, only.grammars).length, 0);
  assert.equal(deriveGrammars({ ...base, imports: [] }).grammars.length, 3);
  assert.equal(deriveGrammars({ ...base, imports: ["shiki/langs/typescript.mjs", "shiki"] }).grammars.length, 3);
  assert.deepEqual(deriveGrammars({ packages: ["react"], imports: [], meta: null }).grammars, []);
});

test("shiki without readable grammar metadata, and undeclared grammar files, fail", () => {
  assert.equal(deriveGrammars({ packages: ["shiki"], imports: [], meta: null }).errors.length, 1);
  const { failed } = runCheck({ inventory: [], problems: [], derivedGrammars: deriveGrammars({ packages: [], grammarFiles: ["apps/client/public/x.tmLanguage.json"] }).grammars }, policy, realGrammars);
  assert.equal(failed, 1);
});

test("tm-grammars metadata is read from the package", async () => {
  const meta = await readGrammarMeta(here("../../licenses/test-fixtures/tm-grammars"));
  assert.deepEqual(meta.map((g) => g.license), ["MIT", "GPL-3.0", "NOASSERTION"]);
  assert.equal(await readGrammarMeta(here("../../licenses/test-fixtures/nonexistent")), null);
});

// ---------- detection, discovery, parsing ----------

test("detectLicense classifies common texts and refuses ambiguous ones", () => {
  assert.equal(detectLicense(MIT_TEXT), "MIT");
  assert.equal(detectLicense("Apache License\n Version 2.0, January 2004"), "Apache-2.0");
  assert.equal(detectLicense("Redistribution and use in source and binary forms, with or without\nNeither the name of X"), "BSD-3-Clause");
  assert.equal(detectLicense("Redistribution and use in source and binary forms, with or without"), "BSD-2-Clause");
  assert.equal(detectLicense("Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies."), "ISC");
  assert.equal(detectLicense("Mozilla Public License Version 2.0\n" + "x".repeat(700) + " \"Secondary License\" means either the GNU General Public License, GNU Affero General Public License"), "MPL-2.0");
  assert.equal(detectLicense("all rights reserved"), "NOASSERTION");
  // GPL title with Apache and MIT mentioned in the body: the GPL is clear, but the MIT grant sentence is a second licence
  assert.equal(detectLicense("GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007\n" + "x".repeat(700) + "\n... compatible with the Apache License, Version 2.0 and the MIT licence ..."), "GPL-3.0");
  assert.equal(detectLicense("GNU GENERAL PUBLIC LICENSE\nVersion 3\n\n" + MIT_TEXT), "NOASSERTION");
  assert.equal(detectLicense("Apache License\nVersion 2.0\n\n" + MIT_TEXT), "NOASSERTION");
});

test("extractCopyright skips the Apache appendix template", () => {
  const text = "Copyright (c) 2020 Ada\n   Copyright [yyyy] [name of copyright owner]\nThe above copyright notice";
  assert.deepEqual(extractCopyright(text), ["Copyright (c) 2020 Ada"]);
});

test("pnpm lockfile: importers, packages and platforms come from the workspace document", () => {
  const lock = readFileSync(here("../../licenses/test-fixtures/pnpm-lock.yaml"), "utf8");
  assert.deepEqual(lockImporters(lock), [".", "apps/client", "tools/new"]);
  assert.deepEqual(lockPackages(lock), ["@esbuild/darwin-arm64@0.28.2", "@esbuild/linux-x64@0.28.2", "react@1.0.0"]);
  assert.deepEqual(lockPlatforms(lock), { os: ["darwin", "linux"], cpu: ["arm64", "x64"], libc: ["glibc"] });
  assert.deepEqual(undeclaredImporters(lockImporters(lock), policy.importers), ["tools/new"]);
});

test("npm entries come from the lockfile graph: prod, client dev and public assets, whatever is installed", () => {
  const lock = readFileSync(here("../../licenses/test-fixtures/pnpm-lock2.yaml"), "utf8");
  const graph = parseLockGraph(lock);
  assert.deepEqual(graph.importers.get("apps/client"), { prod: ["react@1.0.0(scheduler@2.0.0)"], dev: ["msw@3.0.0", "vitest@5.0.0"] });
  assert.deepEqual(reach(graph.importers.get("apps/client").prod, graph.snapshots).sort(), ["@esbuild/win32-x64@0.28.2", "react@1.0.0", "scheduler@2.0.0"]);
  const pk = () => ({ license: "MIT" });
  const rd = () => ({ licenseTexts: [], notices: [] });
  const found = [];
  const { entries, problems } = npmFromLock(lock, policy, (n, v) => { found.push(`${n}@${v}`); return `/p/${n}@${v}`; }, rd, pk);
  assert.deepEqual(problems, []);
  const view = (area) => entries.filter((e) => e.area === area).map((e) => `${e.name}:${e.kind}`).sort();
  assert.deepEqual(view("apps/client"), ["@esbuild/win32-x64:prod", "msw:public", "react:prod", "scheduler:prod", "vitest:dev"]);
  assert.deepEqual(view("edge"), ["@esbuild/win32-x64:prod", "react:prod", "scheduler:prod"]);
  const none = npmFromLock(lock, policy, () => null, rd, pk);
  assert.match(none.problems.join(), /not installed/);
});

test("cargo roots outside the declared ones fail; target and fixtures are ignored", () => {
  const found = ["engine/Cargo.toml", "engine/crates/a/Cargo.toml", "apps/client/src-tauri/Cargo.toml", "tools/x/Cargo.toml", "engine/target/y/Cargo.toml", "z/fixtures/Cargo.toml"];
  assert.deepEqual(undeclaredCargoRoots(found, policy.cargoRoots), ["tools/x/Cargo.toml"]);
});

test("Dockerfile go install lines must match the declared image binaries", () => {
  const ok = [{ path: "D", text: "RUN go install filippo.io/age/cmd/age@v1.4.0 && go install filippo.io/age/cmd/age-keygen@v1.4.0" }];
  assert.deepEqual(checkDockerGoInstalls(ok, policy.goImages), []);
  assert.equal(checkDockerGoInstalls([{ path: "D", text: "RUN go install example.com/tool/cmd/tool@v1.0.0" }], policy.goImages).length, 1);
  assert.equal(checkDockerGoInstalls([{ path: "D", text: "RUN go install filippo.io/age/cmd/age@v1.5.0" }], policy.goImages).length, 1);
});

test("collectors map ecosystem output to entries", () => {
  const read = (dir) => ({ licenseTexts: [{ file: "LICENSE", text: `text of ${dir}` }], notices: [] });
  const go = goEntries(["example.com/m\tv1.0.0\t/mod/m"], "api", "server", "api", () => ({ licenseTexts: [{ file: "LICENSE", text: MIT_TEXT }], notices: [] }));
  assert.equal(go[0].license, "MIT");
  assert.equal(go[0].licenseSource, "detected");
  const merged = mergeGo([...go, ...goEntries(["example.com/m\tv1.0.0\t/mod/m"], "api", "server", "backup-init", read)]);
  assert.deepEqual(merged[0].binaries, ["api", "backup-init"]);
  assert.equal(goVersionFromMod("module x\n\ngo 1.27.3\n"), "1.27.3");
  assert.equal(goVersionFromMod("module x\n\ngo 1.27\n\ntoolchain go1.27.4\n"), "1.27.4");

  const meta = {
    packages: [
      { id: "root", name: "root", version: "0.1.0", license: null, manifest_path: "/w/root/Cargo.toml", targets: [] },
      { id: "dep", name: "dep", version: "1.0.0", license: "MIT", source: REG, manifest_path: "/c/dep/Cargo.toml", targets: [] },
      { id: "dev", name: "dev", version: "1.0.0", license: "GPL-3.0", manifest_path: "/c/dev/Cargo.toml", targets: [] },
      { id: "pm", name: "pm", version: "1.0.0", license: "GPL-3.0", manifest_path: "/c/pm/Cargo.toml", targets: [{ kind: ["proc-macro"] }] },
    ],
    workspace_members: ["root"],
    resolve: { nodes: [
      { id: "root", deps: [{ pkg: "dep", dep_kinds: [{ kind: null }] }, { pkg: "dev", dep_kinds: [{ kind: "dev" }] }, { pkg: "pm", dep_kinds: [{ kind: null }] }] },
      { id: "dep", deps: [] }, { id: "dev", deps: [] }, { id: "pm", deps: [] },
    ] },
  };
  const cargo = cargoEntries(meta, "engine", "server", () => ({ licenseTexts: [], notices: [] }));
  assert.deepEqual(cargo.map((e) => [e.name, e.source]), [["dep", REG]]);
});

test("readTexts picks licence and NOTICE files and ignores source files named license.go", () => {
  const { licenseTexts, notices } = readTexts(here("../../licenses/test-fixtures/pkg"));
  assert.deepEqual(licenseTexts.map((t) => t.file), ["LICENSE"]);
  assert.deepEqual(notices.map((t) => t.file), ["NOTICE"]);
});

test("Studio vendor assets require metadata and a licence file, and become policy-checked notice entries", () => {
  const cleanRoot = here("../../licenses/test-fixtures/vendors/clean");
  const clean = studioVendorEntries(cleanRoot);
  assert.deepEqual(clean.problems, []);
  assert.equal(clean.entries.length, 1);
  assert.equal(clean.entries[0].licenseTexts[0].file, "LICENSE");
  assert.equal(runCheck({ inventory: clean.entries }, policy, realGrammars).failed, 0);
  const page = buildNotices({ inventory: clean.entries }, policy, {}, realGrammars);
  assert.match(page, /Studio asset/);
  assert.match(page, /https:\/\/example\.test\/demo/);
  assert.match(page, /Copyright 2024 Demo Authors/);
  assert.match(page, /Permission is hereby granted/);

  const missingMetadata = studioVendorEntries(here("../../licenses/test-fixtures/vendors/missing-metadata"));
  assert.match(missingMetadata.problems.join("\n"), /demo-1\.2\.3 is missing vendor\.json/);
  const missingLicense = studioVendorEntries(here("../../licenses/test-fixtures/vendors/missing-license"));
  assert.match(missingLicense.problems.join("\n"), /demo-1\.2\.3 is missing a LICENSE file/);

  for (const license of ["GPL-3.0-only", "NOASSERTION"]) {
    const rejected = runCheck({ inventory: [{ ...clean.entries[0], license }] }, policy, realGrammars);
    assert.equal(rejected.failed, 1, `${license} should fail the existing policy`);
  }
});

// ---------- notices ----------

const CANON = { "MPL-2.0": "Mozilla Public License Version 2.0", MIT: "MIT License\n\nCopyright (c) <year> <copyright holders>\n\nPermission is hereby granted, free of charge" };

test("notices page is deterministic, sorted by code point and carries licence text and NOTICE", () => {
  const inv = json("../../licenses/test-fixtures/clean.json").filter((e) => e.license !== "NOASSERTION");
  const a = renderNotices(inv, policy, { texts: CANON });
  assert.equal(a, renderNotices([...inv].reverse(), policy, { texts: CANON }));
  assert.doesNotMatch(a, /\b20\d\d-\d\d-\d\dT/);
  assert.ok(a.indexOf("dompurify") < a.indexOf(">react<"));
  assert.match(a, /\(MPL-2\.0 OR Apache-2\.0\) \(used under Apache-2\.0\)/);
  assert.match(a, /Copyright \(c\) Meta Platforms, Inc\./);
  assert.match(a, /<h2>NOTICE files<\/h2>/);
  assert.match(a, /Copyright 2024 Cure53/);
});

test("sorting is by code point, independent of locale", () => {
  assert.ok(cmp("Zebra", "apple") < 0);
  assert.ok(cmp("a", "b") < 0);
  const rows = mergeInventory([entry("MIT", "client", { name: "b" }), entry("MIT", "client", { name: "Z" }), entry("MIT", "client", { name: "a" })]);
  assert.deepEqual(rows.map((e) => e.name), ["a", "b", "Z"]);
});

test("same name@version from different sources keeps its own NOTICE", () => {
  const a = entry("MIT", "server", { ecosystem: "cargo", name: "dup", source: REG, notices: [{ file: "NOTICE", text: "registry notice" }], licenseTexts: [{ file: "LICENSE", text: MIT_TEXT }] });
  const b = { ...a, source: "git+https://example.com/dup#abc", notices: [{ file: "NOTICE", text: "git notice" }] };
  assert.equal(mergeInventory([a, b]).length, 2);
  const page = renderNotices([a, b], policy, { texts: CANON });
  assert.match(page, /registry notice/);
  assert.match(page, /git notice/);
});

test("notices: packages without a licence file use the vendored SPDX text, and generation fails when it is missing", () => {
  const e = entry("MIT", "client", { author: "Ada <ada@example.com>" });
  const page = renderNotices([e], policy, { texts: CANON });
  assert.match(page, /Copyright \(c\) &lt;year&gt; &lt;copyright holders&gt;/);
  assert.match(page, /Author: Ada/);
  assert.match(page, /standard SPDX text/);
  assert.throws(() => renderNotices([e], policy, { texts: {} }), /no canonical text licenses\/texts\/MIT\.txt/);
});

test("notices skip dev and internal tools, list public assets, and link MPL source", () => {
  const inv = [
    entry("MIT", "client", { name: "vitest", kind: "dev", licenseTexts: [{ file: "L", text: MIT_TEXT }] }),
    entry("MIT", "client", { name: "msw", kind: "public", licenseTexts: [{ file: "L", text: MIT_TEXT }] }),
    fakeInternal(["fixture-internal-binary"]),
    crate("selectors", "0.41.0", "MPL-2.0", { scope: "client", licenseTexts: [{ file: "L", text: "Mozilla Public License Version 2.0" }] }),
  ];
  const page = renderNotices(inv, internalPolicy, { texts: CANON });
  assert.doesNotMatch(page, /vitest/);
  assert.doesNotMatch(page, /internal-tool/);
  assert.match(page, />msw</);
  assert.match(page, /https:\/\/docs\.rs\/crate\/selectors\/0\.41\.0\/source\//);
});

test("notices list derived grammars", () => {
  const page = renderNotices([], policy, { texts: CANON, grammars: [{ name: "typescript", license: "MIT" }] });
  assert.match(page, /<h2>Syntax grammars<\/h2>/);
});

// ---------- CLI ----------

test("cli: check exits 1 on a GPL world and 0 on a clean one; notices --check detects fresh and stale pages, also via a symlink", () => {
  const cli = here("cli.mjs");
  const work = mkdtempSync(here("../../licenses/test-fixtures/work-"));
  try {
    mkdirSync(join(work, "licenses/texts"), { recursive: true });
    mkdirSync(join(work, "apps/client/public"), { recursive: true });
    cpSync(here("../../licenses/policy.json"), join(work, "licenses/policy.json"));
    cpSync(here("../../licenses/grammars.json"), join(work, "licenses/grammars.json"));
    writeFileSync(join(work, "licenses/texts/MIT.txt"), CANON.MIT);
    writeFileSync(join(work, "licenses/texts/MPL-2.0.txt"), CANON["MPL-2.0"]);
    const link = join(work, "cli-link.mjs");
    symlinkSync(cli, link);
    const run = (args) => {
      try {
        return { code: 0, out: execFileSync("node", [link, ...args], { encoding: "utf8", env: { ...process.env, LICENSES_ROOT: work }, stdio: ["ignore", "pipe", "pipe"] }) };
      } catch (e) {
        return { code: e.status, out: String(e.stdout) + String(e.stderr) };
      }
    };
    assert.equal(run(["check", "--world", here("../../licenses/test-fixtures/gpl.json")]).code, 1);
    assert.equal(run(["check", "--world", here("../../licenses/test-fixtures/clean.ok.json")]).code, 0);
    const world = here("../../licenses/test-fixtures/clean.ok.json");
    assert.match(run(["notices", "--check", "--world", world]).out, /stale/, "missing page is stale");
    assert.equal(run(["notices", "--world", world]).code, 0);
    assert.equal(run(["notices", "--check", "--world", world]).code, 0, "fresh page passes");
    const page = join(work, "apps/client/public/open-source-notices.html");
    writeFileSync(page, readFileSync(page, "utf8").replace("Open-source notices", "Edited"));
    const stale = run(["notices", "--check", "--world", world]);
    assert.equal(stale.code, 1);
    assert.match(stale.out, /stale/);
    // the checked-in world contains a package that ships no licence file and no canonical text: generation fails
    rmSync(join(work, "licenses/texts/MIT.txt"));
    rmSync(join(work, "licenses/texts/MPL-2.0.txt"));
    const missing = run(["notices", "--world", here("../../licenses/test-fixtures/gpl.json")]);
    assert.equal(missing.code, 1);
    assert.match(missing.out, /cannot generate notices/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

test("buildNotices adds derived grammars", () => {
  const page = buildNotices({ inventory: [], derivedGrammars: [{ name: "typescript", license: "MIT" }] }, policy, {}, realGrammars);
  assert.match(page, /typescript/);
});

test("client devDependencies are gated: GPL fails, weak copyleft build tools pass only via the policy flag", () => {
  const dev = (license) => entry(license, "client", { kind: "dev" });
  assert.equal(evaluateEntry(dev("GPL-3.0-only"), policy).ok, false);
  assert.equal(evaluateEntry(dev("MPL-2.0"), policy).ok, true);
  assert.equal(evaluateEntry(dev("MPL-2.0"), { ...policy, devToolingAllowServerOnly: false }).ok, false);
  assert.equal(evaluateEntry(entry("MPL-2.0", "client"), policy).ok, false, "prod stays strict");
});

// ---------- committed snapshot (CI runs without installing packages) ----------

const SNAP_LOCK = () => readFileSync(here("../../licenses/test-fixtures/pnpm-lock2.yaml"), "utf8");
const snapPolicy = { ...policy, importers: { ".": "server", "apps/client": "client", edge: "server" }, cargoRoots: { engine: "server" } };
const liveFp = { cargo: { engine: "c1" }, go: { sum: "s1", imports: "i1", images: "g1", directive: "1.27.3" } };
const snapshotFor = (entries) => ({ schema: 1, locks: JSON.parse(JSON.stringify(liveFp)), grammarMeta: null, entries });
const planEntries = () => {
  const { entries } = npmFromLock(SNAP_LOCK(), snapPolicy, (n, v) => `/p/${n}@${v}`, () => ({ licenseTexts: [], notices: [] }), () => ({ license: "MIT" }));
  return entries.map(({ dir, ...e }) => ({ ...e, licenseTexts: [], notices: [] }));
};

test("snapshot matching the lockfiles and fingerprints verifies clean", () => {
  assert.deepEqual(verifySnapshot(snapshotFor(planEntries()), "/nonexistent", snapPolicy, SNAP_LOCK(), liveFp), []);
});

test("snapshot drift fails with the regeneration hint: npm set, integrity, cargo and go fingerprints", () => {
  const hint = /licenses:inventory/;
  const base = planEntries();
  const missing = verifySnapshot(snapshotFor(base.slice(1)), "/x", snapPolicy, SNAP_LOCK(), liveFp);
  assert.equal(missing.length, 1);
  assert.match(missing[0], hint);
  const extra = verifySnapshot(snapshotFor([...base, { ...base[0], name: "left-pad", version: "1.0.0" }]), "/x", snapPolicy, SNAP_LOCK(), liveFp);
  assert.match(extra.join(), /left-pad/);
  const changed = verifySnapshot(snapshotFor(base.map((e) => (e.name === "react" ? { ...e, integrity: "sha512-other" } : e))), "/x", snapPolicy, SNAP_LOCK(), liveFp);
  assert.match(changed.join(), /npm packages drifted/);
  for (const [live, what] of [
    [{ ...liveFp, cargo: { engine: "c2" } }, /engine\/Cargo\.lock changed/],
    [{ ...liveFp, go: { ...liveFp.go, sum: "s2" } }, /go\.sum changed/],
    [{ ...liveFp, go: { ...liveFp.go, imports: "i2" } }, /modules the Go binaries import/],
    [{ ...liveFp, go: { ...liveFp.go, images: "g2" } }, /goImages/],
    [{ ...liveFp, go: { ...liveFp.go, directive: "1.28.0" } }, /go directive/],
  ]) {
    const p = verifySnapshot(snapshotFor(base), "/x", snapPolicy, SNAP_LOCK(), live);
    assert.equal(p.length, 1);
    assert.match(p[0], what);
    assert.match(p[0], hint);
  }
});

test("snapshot stores texts once by digest, no host paths, and hydrates them back", () => {
  const t = { file: "LICENSE", text: MIT_TEXT };
  const inv = [entry("MIT", "client", { name: "a", dir: "/home/x/a", licenseTexts: [t] }), entry("MIT", "client", { name: "b", dir: "/home/x/b", licenseTexts: [t], notices: [{ file: "NOTICE", text: "n" }] })];
  const root = here("../..");
  const { snapshot, blobs } = buildSnapshotForTest(inv);
  assert.equal(Object.keys(blobs).length, 2);
  assert.ok(sha256(MIT_TEXT) in blobs);
  assert.doesNotMatch(JSON.stringify(snapshot), /\/home\/x/);
  assert.equal(hydrate(snapshot, blobs)[1].licenseTexts[0].text, MIT_TEXT);
  assert.throws(() => hydrate(snapshot, {}), /lacks/);
  assert.ok(root);
});

function buildSnapshotForTest(inv) {
  // buildSnapshot fingerprints the real repo (go list); the text handling is what is under test here.
  const out = buildSnapshot({ inventory: inv }, here("../.."), policy, liveFp);
  return out;
}

test("the committed snapshot passes the policy and regenerates the committed notices page", () => {
  const stored = readSnapshot(here("../.."));
  assert.ok(stored, "licenses/inventory.json is committed");
  const inventory = hydrate(stored.snapshot, stored.blobs);
  assert.equal(checkInventory(inventory, policy).violations.length, 0);
  const vendors = studioVendorEntries(here("../..")).entries;
  const page = buildNotices({ inventory: [...inventory, ...vendors] }, policy, canonicalTexts(here("../..")), realGrammars);
  assert.equal(page, readFileSync(here("../../apps/client/public/open-source-notices.html"), "utf8"));
});
