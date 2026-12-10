// Fixture helper for the gate tests, and the tests of lib.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { isMain, readAllow } from './lib.mjs';

/** A throwaway git repository holding `files` ({ path: content }); removed after the tests. */
export function fixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'repo-gate-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

if (isMain(import.meta.url)) {
  test('readAllow accepts entries with a reason', () => {
    const root = fixture({ 'a.allow': '# comment\n\nFOO # because\n' });
    assert.equal(readAllow(join(root, 'a.allow')).get('FOO'), 'because');
  });
  test('readAllow rejects an entry without a reason', () => {
    const root = fixture({ 'a.allow': 'FOO\n' });
    assert.throws(() => readAllow(join(root, 'a.allow')), /reason/);
  });
}
