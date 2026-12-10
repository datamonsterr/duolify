import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture } from './fixture.test.mjs';
import { check } from './md-links.mjs';

test('passes existing, external, anchor and code-block targets', () => {
  const root = fixture({
    'docs/a.md': '[b](b.md#part) [dir](../docs) [web](https://example.com) [here](#x) [root](/docs/b.md)\n```\n[no](missing.md)\n```\n`[no](missing.md)`\n',
    'docs/b.md': 'text\n',
  });
  assert.deepEqual(check(root), []);
});

test('fails broken inline, image and reference targets', () => {
  const root = fixture({ 'a.md': '[x](gone.md) ![y](img/none.png)\n[z]: ./nowhere.md\n' });
  assert.equal(check(root).length, 3);
});
