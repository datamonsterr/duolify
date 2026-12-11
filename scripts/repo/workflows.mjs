#!/usr/bin/env node
// Workflow hygiene (CLAUDE.md "CI/CD Resource & Push Policy"). YAML is parsed with the pinned yq.
// Usage: workflows.mjs [root]
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, readAllow, repoRoot, report } from './lib.mjs';

const CHECKS = './.github/workflows/_checks.yml';
const HOSTED_EXPENSIVE = /\b(macos|windows)-/i;

const triggers = (wf) => {
  const on = wf.on ?? {};
  if (typeof on === 'string') return { [on]: null };
  if (Array.isArray(on)) return Object.fromEntries(on.map((name) => [name, null]));
  return on;
};

// A job gated on `github.event_name == 'push' && ...` (no `||`) never runs for a pull request.
const pushOnly = (job) => {
  const cond = String(job.if ?? '').trim();
  return /^github\.event_name == 'push'(\s*&&|$)/.test(cond) && !cond.includes('||');
};

export function check(root) {
  const dir = join(root, '.github/workflows');
  const allow = readAllow(join(root, 'scripts/repo/workflows.allow'), 2);
  const workflows = new Map();
  for (const name of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).sort()) {
    const json = execFileSync('yq', ['-o=json', '.', join(dir, name)], { encoding: 'utf8' });
    workflows.set(name, JSON.parse(json));
  }
  const errors = [];

  for (const [name, wf] of workflows) {
    const on = triggers(wf);
    const jobs = Object.entries(wf.jobs ?? {});
    // A reusable-only workflow runs inside its caller's concurrency group.
    const reusableOnly = Object.keys(on).join() === 'workflow_call';
    if (!reusableOnly && !allow.has(`concurrency ${name}`)) {
      if (wf.concurrency?.['cancel-in-progress'] !== true) {
        errors.push(`${name}: needs a top-level concurrency with cancel-in-progress: true`);
      }
    }
    for (const [id, job] of jobs) {
      if (!job.uses && job['timeout-minutes'] === undefined) {
        errors.push(`${name}: job ${id} has no timeout-minutes`);
      }
    }
    for (const event of ['pull_request', 'pull_request_target']) {
      if (!(event in on)) continue;
      const filtered = on[event]?.paths || on[event]?.['paths-ignore'];
      const delegated = jobs.every(([, job]) => job.uses === CHECKS || pushOnly(job));
      if (!filtered && !delegated) {
        errors.push(`${name}: ${event} trigger needs paths/paths-ignore, or jobs that only call _checks.yml`);
      }
    }
  }

  const seen = new Set();
  const walk = (name, via) => {
    if (seen.has(name)) return;
    seen.add(name);
    for (const [id, job] of Object.entries(workflows.get(name)?.jobs ?? {})) {
      if (pushOnly(job)) continue;
      if (job.uses?.startsWith('./.github/workflows/')) walk(job.uses.split('/').pop(), via);
      const runner = JSON.stringify([job['runs-on'] ?? '', job.strategy?.matrix ?? '']);
      if (HOSTED_EXPENSIVE.test(runner) && !allow.has(`runner ${id}`)) {
        errors.push(`${name}: job ${id} uses a macOS/Windows runner reachable from pull_request (${via})`);
      }
    }
  };
  for (const [name, wf] of workflows) {
    const on = triggers(wf);
    if ('pull_request' in on || 'pull_request_target' in on) walk(name, name);
  }
  return errors;
}

if (isMain(import.meta.url)) report('repo:workflows', check(resolve(process.argv[2] ?? repoRoot)));
