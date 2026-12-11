#!/usr/bin/env node
// Every env var read by services/api, engine and the edge wrangler configs is documented in
// .env.example or infra/deploy/.env.example, or listed with a reason in scripts/repo/env.allow.
// Usage: env-example.mjs [root]
// Limit: only literal names passed to an env-reading call are seen; names built at run time
// (table-driven loops, prefix + suffix) are not.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isMain, listFiles, readAllow, repoRoot, report } from './lib.mjs';

const NAME = '"([A-Z][A-Z0-9_]*[A-Z0-9])"';
const GO = [
  // os.Getenv("X"), os.LookupEnv("X"), getenv("X"), envOr("X", ..), requireEnv("X")
  new RegExp(`\\b\\w*(?:[Gg]etenv|LookupEnv|[Ee]nv(?:Or|Int|Bool|Duration|Default)?)\\(\\s*${NAME}`, 'g'),
  // DrainTimeoutFrom(os.Getenv, "X")
  new RegExp(`\\b[Gg]etenv,\\s*${NAME}`, 'g'),
  // `env:"X"` struct tags
  /\benv:"([A-Z][A-Z0-9_]*[A-Z0-9])[",]/g,
];
// read("X", ..) is only an env read in a function that also holds a getenv.
const GO_HELPER = new RegExp(`(?<![.\\w])read\\(\\s*${NAME}`, 'g');
const RUST = [
  new RegExp(`\\benv::var(?:_os)?\\(\\s*${NAME}`, 'g'),
  new RegExp(`\\b(?:option_)?env!\\(\\s*${NAME}`, 'g'),
  // clap: #[arg(long, env = "X")]
  new RegExp(`#\\[(?:arg|clap)\\([^\\]]*?\\benv\\s*=\\s*${NAME}`, 'g'),
  // lookup closures: get("X"), key("X"), lookup("X"), env("X") as free functions
  new RegExp(`(?<![.\\w])(?:get|key|lookup|env)\\(\\s*${NAME}`, 'g'),
];

const isTest = (file) =>
  /_test\.go$|(^|\/)(tests?|testdata|fixtures|benches|examples)\/|(^|\/)(tests|[a-z0-9_]+_tests?)\.rs$/.test(file);

/** Drop line comments and the trailing `#[cfg(test)] mod x { .. }` block of a Rust file. */
const strip = (source, file) => {
  let text = source.replace(/^\s*\/\/.*$/gm, '');
  if (file.endsWith('.rs')) text = text.split(/^#\[cfg\(test\)\]\s*\nmod \w+\s*\{/m)[0];
  return text;
};

/** Parse JSON with comments and trailing commas (wrangler.jsonc). */
export const parseJsonc = (text) =>
  JSON.parse(
    text
      .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? '')
      .replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_, string) => string ?? ''),
  );

export function usedVars(root) {
  const used = new Map();
  const add = (name, file) => used.has(name) || used.set(name, file);
  for (const file of listFiles(root, 'services/api', 'engine')) {
    if (!/\.(go|rs)$/.test(file) || isTest(file)) continue;
    const source = strip(readFileSync(join(root, file), 'utf8'), file);
    const patterns = file.endsWith('.go') ? [...GO] : RUST;
    if (file.endsWith('.go') && /\bgetenv\b/.test(source)) patterns.push(GO_HELPER);
    for (const pattern of patterns) {
      for (const match of source.matchAll(pattern)) add(match[1], file);
    }
  }
  for (const file of listFiles(root, 'edge')) {
    if (!/(^|\/)wrangler\.jsonc?$/.test(file)) continue;
    const config = parseJsonc(readFileSync(join(root, file), 'utf8'));
    for (const scope of [config, ...Object.values(config.env ?? {})]) {
      for (const name of Object.keys(scope.vars ?? {})) add(name, file);
    }
  }
  return used;
}

export function check(root) {
  const documented = new Set();
  for (const file of ['.env.example', 'infra/deploy/.env.example']) {
    const path = join(root, file);
    if (!existsSync(path)) continue;
    for (const match of readFileSync(path, 'utf8').matchAll(/^\s*#?\s*(?:export )?([A-Z][A-Z0-9_]*)=/gm)) {
      documented.add(match[1]);
    }
  }
  const allow = readAllow(join(root, 'scripts/repo/env.allow'));
  return [...usedVars(root)]
    .filter(([name]) => !documented.has(name) && !allow.has(name))
    .sort()
    .map(([name, file]) => `${name} (read in ${file}) is not in .env.example; document it there or add it to scripts/repo/env.allow`);
}

if (isMain(import.meta.url)) report('repo:env-example', check(resolve(process.argv[2] ?? repoRoot)));
