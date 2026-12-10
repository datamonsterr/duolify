import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './fixture.test.mjs';
import { check } from './workflows.mjs';

const concurrency = 'concurrency:\n  group: g\n  cancel-in-progress: true\n';
const caller = `on:\n  pull_request:\n${concurrency}jobs:\n  checks:\n    uses: ./.github/workflows/_checks.yml\n`;
const checks = (runner) =>
  `on:\n  workflow_call:\njobs:\n  ios:\n    runs-on: ${runner}\n    timeout-minutes: 5\n    steps: []\n`;

test('passes a caller of _checks.yml and an allowlisted macOS job', () => {
  const root = fixture({
    '.github/workflows/pr.yml': caller,
    '.github/workflows/_checks.yml': checks('macos-15'),
    'scripts/repo/workflows.allow': 'runner ios # advisory\n',
  });
  assert.deepEqual(check(root), []);
});

test('fails without concurrency, timeout, path filter, and on a reachable macOS runner', () => {
  const root = fixture({
    '.github/workflows/bad.yml': 'on:\n  pull_request:\njobs:\n  build:\n    runs-on: ubuntu-24.04\n    steps: []\n',
    '.github/workflows/pr.yml': caller,
    '.github/workflows/_checks.yml': checks('macos-15'),
  });
  const errors = check(root).join('\n');
  assert.match(errors, /bad\.yml: needs a top-level concurrency/);
  assert.match(errors, /bad\.yml: job build has no timeout-minutes/);
  assert.match(errors, /bad\.yml: pull_request trigger needs paths/);
  assert.match(errors, /job ios uses a macOS\/Windows runner/);
});
