import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check } from './area-contract.mjs';
import { fixture } from './fixture.test.mjs';

const task = (name) => `["${name}"]\nrun = "true"\n`;
const rootToml = (lint, others) =>
  `[lint]\ndepends = [${lint}]\n[test]\ndepends = [${others('test')}]\n[build]\ndepends = [${others('build')}]\n`;
const tasks = ['api:lint', 'api:test', 'api:build', 'proto:lint'].map(task).join('');

test('passes when roots list every area and proto only lints', () => {
  const root = fixture({
    '.mise/tasks/root.toml': rootToml('"api:lint", "proto:lint"', (v) => `"api:${v}"`),
    '.mise/tasks/api.toml': tasks,
  });
  assert.deepEqual(check(root), []);
});

test('fails for a complete area missing from the roots and an undefined dependency', () => {
  const root = fixture({
    '.mise/tasks/root.toml': rootToml('"api:lint", "proto:lint", "web:lint"', (v) => `"api:${v}"`),
    '.mise/tasks/api.toml': tasks + ['edge:lint', 'edge:test', 'edge:build'].map(task).join(''),
  });
  const errors = check(root).join('\n');
  assert.match(errors, /web:lint, which is not defined/);
  assert.match(errors, /edge:test is missing from root test/);
});
