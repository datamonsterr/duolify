#!/usr/bin/env node
// Task contract (AGENTS.md "Rules"): every area in a root lint/test/build list exposes that task,
// and an area with all of <area>:lint, :test, :build is in all three roots. proto only lints.
// Usage: area-contract.mjs [root]
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, readAllow, repoRoot, report } from './lib.mjs';

const VERBS = ['lint', 'test', 'build'];
const LINT_ONLY = new Set(['proto']);

export function check(root) {
  const dir = join(root, '.mise/tasks');
  const tasks = new Set();
  const roots = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.toml'))) {
    // Split at table headers; a header is `[name]` or `["area:name"]` at column 0.
    const sections = readFileSync(join(dir, file), 'utf8').split(/^\[(?="|[A-Za-z])/m);
    for (const section of sections.slice(1)) {
      const name = section.match(/^"?([^"\]\n]+)"?\]/)?.[1];
      if (!name) continue;
      tasks.add(name);
      if (VERBS.includes(name)) {
        const list = section.match(/^depends\s*=\s*\[([\s\S]*?)\]/m)?.[1] ?? '';
        roots[name] = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
      }
    }
  }
  const allow = readAllow(join(root, 'scripts/repo/areas.allow'));
  const errors = [];
  for (const verb of VERBS) {
    if (!roots[verb]) errors.push(`no root "${verb}" task with a depends list`);
    for (const dep of roots[verb] ?? []) {
      if (!tasks.has(dep)) errors.push(`root ${verb} depends on ${dep}, which is not defined`);
    }
  }
  const listed = (area, verb) => roots[verb]?.includes(`${area}:${verb}`) ?? false;
  const areas = new Set(
    [...tasks].filter((t) => VERBS.includes(t.split(':')[1]) && t.split(':').length === 2).map((t) => t.split(':')[0]),
  );
  for (const area of [...areas].sort()) {
    if (allow.has(area)) continue;
    if (LINT_ONLY.has(area)) {
      if (!listed(area, 'lint')) errors.push(`${area}:lint is missing from root lint`);
      continue;
    }
    const complete = VERBS.every((verb) => tasks.has(`${area}:${verb}`));
    const inAnyRoot = VERBS.some((verb) => listed(area, verb));
    if (!complete && !inAnyRoot) continue;
    for (const verb of VERBS) {
      if (!tasks.has(`${area}:${verb}`)) errors.push(`area ${area} must expose ${area}:${verb}`);
      else if (!listed(area, verb)) errors.push(`${area}:${verb} is missing from root ${verb}`);
    }
  }
  return errors;
}

if (isMain(import.meta.url)) report('repo:area-contract', check(resolve(process.argv[2] ?? repoRoot)));
