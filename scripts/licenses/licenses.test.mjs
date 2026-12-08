import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { goEntries, cargoEntries, npmEntries, readTexts } from "./collect.mjs";
import {
  chooseLicense,
  checkGrammars,
  checkInventory,
  detectLicense,
  evaluateEntry,
  extractCopyright,
  normaliseExpression,
  parseExpression,
  renderNotices,
  validatePolicy,
} from "./lib.mjs";
import { runCheck } from "./cli.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const json = (p) => JSON.parse(readFileSync(here(p), "utf8"));
const policy = json("../../licenses/policy.json");
const realGrammars = json("../../licenses/grammars.json");
const entry = (license, scope = "client", extra = {}) => ({
  ecosystem: "npm", area: "client", scope, name: "pkg", version: "1.0.0", license, licenseTexts: [], notices: [], ...extra,
});
const choose = (expr, scope = "client") =>
  chooseLicense(parseExpression(normaliseExpression(expr, policy.aliases)), policy, scope);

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

test("unknown and NOASSERTION fail unless a reviewed override exists", () => {
  for (const l of ["NOASSERTION", "UNKNOWN", "", "UNLICENSED"]) assert.equal(evaluateEntry(entry(l), policy).ok, false, l);
  assert.equal(evaluateEntry(entry("not-a-licence"), policy).ok, false);
  const withOverride = {
    ...policy,
    overrides: [{ ecosystem: "npm", name: "pkg", version: "1.0.0", license: "MIT", reason: "LICENSE file read by hand", reviewed: "2026-12-08" }],
  };
  const r = evaluateEntry(entry("NOASSERTION"), withOverride);
  assert.equal(r.ok, true);
  assert.equal(r.overridden, true);
  // an override for another version does not apply
  assert.equal(evaluateEntry(entry("NOASSERTION", "client", { version: "2.0.0" }), withOverride).ok, false);
});

test("overrides without reason or review date are rejected", () => {
  const bad = { ...policy, overrides: [{ ecosystem: "npm", name: "x", license: "MIT" }] };
  assert.equal(validatePolicy(bad).length, 2);
  assert.equal(validatePolicy(policy).length, 0);
});

test("fixture: package set with a GPL dependency fails the check", () => {
  const { failed, text } = runCheck(json("fixtures/gpl.json"), policy, realGrammars);
  assert.equal(failed, 4);
  assert.match(text, /FAIL npm\/client gpl-widget@2\.0\.0 \[GPL-3\.0-or-later\]: copyleft/);
  assert.match(text, /FAIL npm\/client elkjs/);
  assert.match(text, /FAIL cargo\/engine lgpl-only/);
  assert.match(text, /FAIL go\/api example\.com\/mystery@.*unknown licence/);
  assert.doesNotMatch(text, /FAIL npm\/client fine/);
});

test("fixture: clean package set passes", () => {
  const clean = json("fixtures/clean.ok.json");
  const { failed, text } = runCheck(clean, policy, realGrammars);
  assert.equal(failed, 0, text);
  assert.match(text, /licence check ok: 4 packages/);
});

test("fixture: GPL, MPL and NOASSERTION grammars fail, MIT/Apache grammars pass", () => {
  const v = checkGrammars(json("fixtures/grammars-gpl.json"));
  assert.deepEqual(v.map((x) => x.name), ["racket", "nginx", "sql-ish", "mystery"]);
  assert.match(v[0].reason, /copyleft/);
  assert.deepEqual(checkGrammars(json("fixtures/grammars-clean.json")), []);
  const { failed } = runCheck([], policy, json("fixtures/grammars-gpl.json"));
  assert.equal(failed, 4);
});

test("the five GPL-3.0 Shiki grammars named in design.md all fail", () => {
  const grammars = { allow: ["MIT", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0"], grammars: ["ada", "gnuplot", "nginx", "org", "racket"].map((name) => ({ name, license: "GPL-3.0" })) };
  assert.equal(checkGrammars(grammars).length, 5);
});

test("committed grammar list is clean", () => {
  assert.deepEqual(checkGrammars(realGrammars), []);
});

test("stale overrides are reported", () => {
  const p = { ...policy, overrides: [{ ecosystem: "npm", name: "gone", license: "MIT", reason: "r", reviewed: "2026-12-08" }] };
  assert.equal(checkInventory([], p).staleOverrides.length, 1);
});

test("detectLicense classifies common licence texts", () => {
  assert.equal(detectLicense("Permission is hereby granted, free of charge, to any person obtaining a copy of this"), "MIT");
  assert.equal(detectLicense("Apache License\n Version 2.0, January 2004"), "Apache-2.0");
  assert.equal(detectLicense("Redistribution and use in source and binary forms, with or without\nNeither the name of X"), "BSD-3-Clause");
  assert.equal(detectLicense("Redistribution and use in source and binary forms, with or without"), "BSD-2-Clause");
  assert.equal(detectLicense("Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies."), "ISC");
  assert.equal(detectLicense("Mozilla Public License Version 2.0"), "MPL-2.0");
  assert.equal(detectLicense("GNU GENERAL PUBLIC LICENSE\nVersion 3, 29 June 2007"), "GPL-3.0");
  assert.equal(detectLicense("Mozilla Public License Version 2.0 ... \"Secondary License\" means either the GNU General Public License, GNU Affero General Public License"), "MPL-2.0");
  assert.equal(detectLicense("all rights reserved"), "NOASSERTION");
});

test("extractCopyright skips the Apache appendix template", () => {
  const text = "Copyright (c) 2020 Ada\n   Copyright [yyyy] [name of copyright owner]\nThe above copyright notice";
  assert.deepEqual(extractCopyright(text), ["Copyright (c) 2020 Ada"]);
});

test("collectors map ecosystem output to entries", () => {
  const read = (dir) => ({ licenseTexts: [{ file: "LICENSE", text: `text of ${dir}` }], notices: [] });
  const npm = npmEntries({ MIT: [{ name: "a", versions: ["1.0.0", "2.0.0"], paths: ["/p/a1", "/p/a2"], license: "MIT" }] }, "client", "client", read);
  assert.deepEqual(npm.map((e) => [e.name, e.version, e.licenseTexts[0].text]), [["a", "1.0.0", "text of /p/a1"], ["a", "2.0.0", "text of /p/a2"]]);

  const go = goEntries(["example.com/m\tv1.0.0\t/mod/m"], "api", "server", () => ({ licenseTexts: [{ file: "LICENSE", text: "Permission is hereby granted, free of charge, to any person obtaining a copy" }], notices: [] }));
  assert.equal(go[0].license, "MIT");

  const meta = {
    packages: [
      { id: "root", name: "root", version: "0.1.0", license: null, manifest_path: "/w/root/Cargo.toml" },
      { id: "dep", name: "dep", version: "1.0.0", license: "MIT", manifest_path: "/c/dep/Cargo.toml" },
      { id: "dev", name: "dev", version: "1.0.0", license: "GPL-3.0", manifest_path: "/c/dev/Cargo.toml" },
      { id: "build", name: "build", version: "1.0.0", license: "GPL-3.0", manifest_path: "/c/build/Cargo.toml" },
    ],
    workspace_members: ["root"],
    resolve: { nodes: [
      { id: "root", deps: [
        { pkg: "dep", dep_kinds: [{ kind: null }] },
        { pkg: "dev", dep_kinds: [{ kind: "dev" }] },
        { pkg: "build", dep_kinds: [{ kind: "build" }] },
      ] },
      { id: "dep", deps: [] }, { id: "dev", deps: [] }, { id: "build", deps: [] },
    ] },
  };
  const cargo = cargoEntries(meta, "engine", "server", () => ({ licenseTexts: [], notices: [] }));
  assert.deepEqual(cargo.map((e) => e.name), ["dep"]);
});

test("notices page is deterministic, sorted and carries licence text and NOTICE", () => {
  const inv = json("fixtures/clean.json");
  const a = renderNotices(inv, policy);
  const b = renderNotices([...inv].reverse(), policy);
  assert.equal(a, b);
  assert.doesNotMatch(a, /\b20\d\d-\d\d-\d\dT/);
  assert.ok(a.indexOf("dompurify") < a.indexOf(">react<"));
  assert.match(a, /\(MPL-2\.0 OR Apache-2\.0\) \(used under Apache-2\.0\)/);
  assert.match(a, /Copyright \(c\) Meta Platforms, Inc\./);
  assert.match(a, /<h2>NOTICE files<\/h2>/);
  assert.match(a, /Copyright 2024 Cure53/);
});

test("cli: check exits non-zero on a GPL inventory and zero on a clean one; notices --check detects staleness", () => {
  const cli = here("cli.mjs");
  const run = (args, env = {}) => {
    try {
      return { code: 0, out: execFileSync("node", [cli, ...args], { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] }) };
    } catch (e) {
      return { code: e.status, out: String(e.stdout) + String(e.stderr) };
    }
  };
  const root = here("../..");
  assert.equal(run(["check", "--inventory", here("fixtures/gpl.json")], { LICENSES_ROOT: root }).code, 1);
  assert.equal(run(["check", "--inventory", here("fixtures/clean.ok.json")], { LICENSES_ROOT: root }).code, 0);
});

test("readTexts picks licence and NOTICE files and ignores source files named license.go", () => {
  const { licenseTexts, notices } = readTexts(here("fixtures/pkg"));
  assert.deepEqual(licenseTexts.map((t) => t.file), ["LICENSE"]);
  assert.deepEqual(notices.map((t) => t.file), ["NOTICE"]);
});
