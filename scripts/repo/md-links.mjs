#!/usr/bin/env node
// Every relative link and image target in tracked Markdown resolves to a file or directory.
// Usage: md-links.mjs [root]
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { isMain, listFiles, repoRoot, report } from './lib.mjs';

const EXCLUDED = /(^|\/)node_modules\/|^\.otherskill\/bank\/|^openspec\/changes\/archive\//;

/** Blank out fenced blocks, inline code and HTML comments, keeping line numbers. */
const prose = (text) => {
  let fence = null;
  const lines = text.split('\n').map((line) => {
    const marker = line.match(/^\s*(?:>\s*)*(`{3,}|~{3,})/)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return '';
    }
    if (marker) {
      fence = marker;
      return '';
    }
    return line.replace(/(`+)(?:(?!\1).)+\1/g, '');
  });
  return lines.join('\n').replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ''));
};

const targets = (line) => [
  // [text](target "title") and ![alt](<target>); one level of parentheses inside the target.
  ...[...line.matchAll(/\]\(\s*(<[^>]*>|(?:[^()\s]|\([^()\s]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)].map((m) => m[1]),
  // [id]: target
  ...[...line.matchAll(/^\s{0,3}\[(?!\^)[^\]]+\]:\s+(<[^>]*>|\S+)/g)].map((m) => m[1]),
  // <img src="..."> and <a href="...">
  ...[...line.matchAll(/<(?:img|a|source)\b[^>]*?\s(?:src|href)="([^"]+)"/g)].map((m) => m[1]),
];

export function check(root) {
  const errors = [];
  for (const file of listFiles(root, '*.md')) {
    if (EXCLUDED.test(file)) continue;
    prose(readFileSync(join(root, file), 'utf8'))
      .split('\n')
      .forEach((line, index) => {
        for (const raw of targets(line)) {
          const target = raw.replace(/^<|>$/g, '');
          if (!target || target.startsWith('#') || target.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue;
          let path = target.split(/[#?]/)[0];
          try {
            path = decodeURIComponent(path);
          } catch {
            // keep a literal % as written
          }
          const full = path.startsWith('/') ? join(root, path) : resolve(root, dirname(file), path);
          if (!existsSync(full)) errors.push(`${file}:${index + 1}: broken link ${target}`);
        }
      });
  }
  return errors;
}

if (isMain(import.meta.url)) report('repo:md-links', check(resolve(process.argv[2] ?? repoRoot)));
