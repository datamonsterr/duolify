import assert from 'node:assert/strict';
import { test } from 'node:test';
import { check } from './env-example.mjs';
import { fixture } from './fixture.test.mjs';

const code = {
  'services/api/main.go': 'a := os.Getenv("FROM_GO")\nb := getenv("FROM_LOADER")\nc := Drain(os.Getenv, "FROM_ARG")\n',
  'services/api/main_test.go': 'os.Getenv("ONLY_IN_GO_TEST")\n',
  'engine/src/main.rs':
    'std::env::var("FROM_RUST");\n#[arg(long, env = "FROM_CLAP")]\n#[cfg(test)]\nmod tests {\n  fn t() { std::env::var("ONLY_IN_RUST_TEST"); }\n}\n',
  'edge/wrangler.jsonc': '{ // comment\n "vars": { "FROM_WRANGLER": "https://x", },\n}\n',
};

test('passes when every variable is documented or allowlisted', () => {
  const root = fixture({
    ...code,
    '.env.example': 'FROM_GO=\n# FROM_LOADER=1\nFROM_ARG=\nFROM_RUST=\n',
    'infra/deploy/.env.example': 'FROM_CLAP=\n',
    'scripts/repo/env.allow': 'FROM_WRANGLER # test\n',
  });
  assert.deepEqual(check(root), []);
});

test('fails for each undocumented variable and ignores tests', () => {
  const names = check(fixture(code)).map((e) => e.split(' ')[0]);
  assert.deepEqual(names, ['FROM_ARG', 'FROM_CLAP', 'FROM_GO', 'FROM_LOADER', 'FROM_RUST', 'FROM_WRANGLER']);
});
