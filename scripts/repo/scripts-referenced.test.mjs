import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './fixture.test.mjs';
import { check } from './scripts-referenced.mjs';

const files = {
  '.mise/tasks/a.toml': 'run = "bash scripts/ci/used.sh"\n',
  'scripts/ci/used.sh': 'source "$(dirname "$0")/helper.sh"\n',
  'scripts/ci/helper.sh': 'true\n',
  'scripts/ci/x.allow': '\n',
};

test('passes scripts used by a task or by another script', () => {
  assert.deepEqual(check(fixture(files)), []);
});

test('fails a script referenced only by a comment or its own test', () => {
  const root = fixture({
    ...files,
    '.mise/tasks/b.toml': '# scripts/ci/orphan.sh\n',
    'scripts/ci/orphan.sh': 'true\n',
    'scripts/ci/orphan.test.sh': 'bash scripts/ci/orphan.sh\n',
  });
  const errors = check(root);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /^scripts\/ci\/orphan\.sh /);
});
