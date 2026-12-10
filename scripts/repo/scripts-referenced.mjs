#!/usr/bin/env node
// No ad-hoc scripts (AGENTS.md "Rules"): every file under scripts/ is referenced by a mise task,
// .github/**, lefthook.yml, a git hook or another script. Allowlists, tests and data files are exempt.
// Usage: scripts-referenced.mjs [root]
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isMain, listFiles, repoRoot, report } from './lib.mjs';

const EXEMPT = /\.allow$|\.test\.[a-z]+$|\.(sha256|json|txt|csv|md)$/;
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function check(root) {
  const scripts = listFiles(root, 'scripts');
  const referrers = [...scripts, ...listFiles(root, '.mise/tasks', '.github', 'lefthook.yml', 'infra/hooks')]
    // A script's own test does not make it part of a workflow.
    .filter((f) => !/\.test\.[a-z]+$|\.allow$/.test(f))
    .map((file) => [file, readFileSync(join(root, file), 'utf8').replace(/^\s*(#(?!!)|\/\/).*$/gm, '')]);

  return scripts
    .filter((script) => !EXEMPT.test(script))
    .filter((script) => {
      const name = escape(basename(script));
      return !referrers.some(([file, text]) => {
        if (file === script) return false;
        if (text.includes(script)) return true;
        // Siblings refer to each other as ./name or "$(dirname ...)/name".
        return dirname(file) === dirname(script) && new RegExp(`/${name}(?![\\w.-])`).test(text);
      });
    })
    .map((script) => `${script} is not referenced; call it from a task in .mise/tasks or remove it`);
}

if (isMain(import.meta.url)) report('repo:scripts-referenced', check(resolve(process.argv[2] ?? repoRoot)));
