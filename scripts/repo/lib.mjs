// Shared helpers for the repo gates (scripts/repo/*.mjs).
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = resolve(fileURLToPath(import.meta.url), '../../..');

/** Tracked plus untracked, non-ignored files, so a new file is checked before it is committed. */
export function listFiles(root, ...pathspecs) {
  const out = execFileSync(
    'git',
    ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return [...new Set(out.split('\0').filter((f) => f && existsSync(join(root, f))))];
}

/**
 * Allowlist lines are `<key...> # reason`; `#` lines and blanks are comments.
 * `fields` is the number of whitespace-separated key words. A missing reason is an error.
 */
export function readAllow(file, fields = 1) {
  const entries = new Map();
  if (!existsSync(file)) return entries;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const [keyPart, ...rest] = line.split('#');
    const words = keyPart.trim().split(/\s+/);
    const reason = rest.join('#').trim();
    if (words.length !== fields || !reason) {
      throw new Error(`${file}: expected ${fields} word(s) then "# reason": ${line}`);
    }
    entries.set(words.join(' '), reason);
  }
  return entries;
}

export function report(gate, errors) {
  if (errors.length === 0) {
    console.log(`${gate}: ok`);
    return;
  }
  for (const error of errors) console.error(`${gate}: ${error}`);
  process.exitCode = 1;
}

export const isMain = (url) => process.argv[1] && resolve(process.argv[1]) === fileURLToPath(url);
