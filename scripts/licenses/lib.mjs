// Pure licence logic: SPDX expressions, policy evaluation, grammar check, text detection, notices page.
// No I/O here, so the tests can feed fake package sets.

const UNKNOWN = new Set(["", "UNKNOWN", "NOASSERTION", "NONE", "UNLICENSED"]);
const COPYLEFT = /^(A|L)?GPL(-|$)/i;

// ---------- SPDX expressions ----------

/** Normalise legacy syntax: "MIT/Apache-2.0" and "A / B" mean OR. */
export function normaliseExpression(raw, aliases = {}) {
  let s = String(raw ?? "").trim();
  if (aliases[s]) s = aliases[s];
  s = s.replace(/\s*\/\s*/g, " OR ");
  return s;
}

const ID = /^[A-Za-z0-9][A-Za-z0-9.+-]*$/;
const OPERATORS = new Set(["AND", "OR", "WITH"]);

function tokenize(expr) {
  return expr.match(/\(|\)|[^\s()]+/g) ?? [];
}

/**
 * Parse into {id}|{op:"OR"|"AND",args}. "X WITH Y" becomes the single id "X WITH Y".
 * Strict: operators are upper case, ids are SPDX-shaped, no empty operands or trailing tokens.
 */
export function parseExpression(expr) {
  const toks = tokenize(expr);
  let i = 0;
  const fail = () => {
    throw new Error(`invalid licence expression: "${expr}"`);
  };
  const parseOr = () => {
    const args = [parseAnd()];
    while (toks[i] === "OR") {
      i++;
      args.push(parseAnd());
    }
    return args.length === 1 ? args[0] : { op: "OR", args };
  };
  const parseAnd = () => {
    const args = [parseAtom()];
    while (toks[i] === "AND") {
      i++;
      args.push(parseAtom());
    }
    return args.length === 1 ? args[0] : { op: "AND", args };
  };
  const parseAtom = () => {
    const t = toks[i++];
    if (t === undefined) fail();
    if (t === "(") {
      const node = parseOr();
      if (toks[i++] !== ")") fail();
      return node;
    }
    if (!ID.test(t) || OPERATORS.has(t.toUpperCase())) fail();
    if (toks[i] === "WITH") {
      const exc = toks[i + 1];
      if (exc === undefined || !ID.test(exc) || OPERATORS.has(exc.toUpperCase())) fail();
      i += 2;
      return { id: `${t} WITH ${exc}` };
    }
    return { id: t };
  };
  const tree = parseOr();
  if (i !== toks.length) fail();
  return tree;
}

/** Every licence id mentioned in an expression. */
export function idsOf(node) {
  return node.id ? [node.id] : node.args.flatMap(idsOf);
}

// ---------- policy ----------

const bytes = (s) => Buffer.from(s, "utf8");
/** Locale-independent order: UTF-8 byte order equals code point order. */
export const cmp = (a, b) => Buffer.compare(bytes(a), bytes(b));

export function validatePolicy(policy) {
  const errors = [];
  const need = (list, kind, keys) => {
    for (const [i, o] of (list ?? []).entries()) {
      for (const k of keys) {
        if (!o[k] || !String(o[k]).trim()) errors.push(`${kind}[${i}] (${o.name ?? "?"}): "${k}" is required`);
      }
    }
  };
  need(policy.overrides, "overrides", ["ecosystem", "name", "version", "license", "reason", "reviewed"]);
  need(policy.clientExceptions, "clientExceptions", ["ecosystem", "name", "version", "license", "reason", "reviewed"]);
  for (const [i, o] of (policy.overrides ?? []).entries()) {
    if (o.internalOnly && !(o.binaries ?? []).length) {
      errors.push(`overrides[${i}] (${o.name}): internalOnly needs "binaries"`);
    }
  }
  return errors;
}

function canonical(id, policy) {
  const all = [...policy.allow, ...(policy.serverOnly ?? [])];
  const lower = id.toLowerCase();
  return all.find((a) => a.toLowerCase() === lower) ?? id.replace(/\+$/, "");
}

/** Reject WITH exceptions that are not on the policy list. Returns an error message or null. */
function badException(node, policy) {
  const allowed = new Set(policy.withExceptions ?? []);
  for (const id of idsOf(node)) {
    const [, exc] = id.split(" WITH ");
    if (exc && !allowed.has(exc)) return `licence exception "${exc}" is not on the policy list (withExceptions)`;
  }
  return null;
}

/**
 * Pick the allowed alternative of an expression. Returns the licence ids used, or null.
 * Preference follows policy order (allow first, then serverOnly), so DOMPurify
 * "MPL-2.0 OR Apache-2.0" resolves to Apache-2.0 and "MIT OR LGPL-3.0-or-later" to MIT.
 */
export function chooseLicense(node, policy, scope) {
  const order = [...policy.allow, ...(policy.serverOnly ?? [])];
  const rank = (id) => order.indexOf(id);
  const solve = (n) => {
    if (n.id) {
      const id = canonical(n.id, policy);
      if (policy.allow.includes(id)) return [id];
      if (scope === "server" && (policy.serverOnly ?? []).includes(id)) return [id];
      return null;
    }
    const parts = n.args.map(solve);
    if (n.op === "AND") return parts.every(Boolean) ? parts.flat() : null;
    const ok = parts.filter(Boolean);
    if (!ok.length) return null;
    return ok.sort((a, b) => Math.max(...a.map(rank)) - Math.max(...b.map(rank)))[0];
  };
  return solve(node);
}

/** True when every alternative of the expression needs a GPL-family licence. */
export function copyleftOnly(node) {
  const solve = (n) => {
    if (n.id) return !COPYLEFT.test(n.id.split(" WITH ")[0]);
    const parts = n.args.map(solve);
    return n.op === "AND" ? parts.every(Boolean) : parts.some(Boolean);
  };
  return !solve(node);
}

const sameVersion = (o, e) => o.ecosystem === e.ecosystem && o.name === e.name && o.version === e.version;

function failureReason(raw, node, policy, scope) {
  if (UNKNOWN.has(String(raw).trim().toUpperCase())) {
    return `no declared licence ("${raw}"): add a version-bound reviewed override with a reason to licenses/policy.json`;
  }
  const ids = idsOf(node).map((i) => canonical(i, policy));
  const bad = ids.filter((id) => COPYLEFT.test(id));
  if (bad.length && copyleftOnly(node)) return `copyleft licence ${bad.join(", ")} (no allowed alternative)`;
  const serverOnly = ids.filter((id) => (policy.serverOnly ?? []).includes(id));
  if (serverOnly.length && scope === "client") {
    return `${serverOnly.join(", ")} is allowed server side only, but this ships in the client`;
  }
  return `licence "${raw}" is not on the allowlist`;
}

const fail = (raw, reason, extra = {}) => ({ ok: false, chosen: null, raw, overridden: false, internal: false, reason, ...extra });

/** Evaluate one inventory entry. */
export function evaluateEntry(entry, policy) {
  const override = (policy.overrides ?? []).find((o) => sameVersion(o, entry));
  const exception = (policy.clientExceptions ?? []).find((o) => sameVersion(o, entry));
  let raw = entry.license;
  let node;
  try {
    node = parseExpression(normaliseExpression(raw, policy.aliases));
  } catch (e) {
    if (!override) return fail(raw, e.message);
  }
  if (override) {
    // A declared GPL-family-only licence can never be cleared by an override.
    if (entry.licenseSource === "declared" && node && copyleftOnly(node)) {
      return fail(raw, `override for ${entry.name}@${entry.version} rejected: declared licence "${raw}" is GPL-family only`);
    }
    raw = override.license;
    try {
      node = parseExpression(normaliseExpression(raw, policy.aliases));
    } catch (e) {
      return fail(raw, `override licence: ${e.message}`);
    }
  }
  const excErr = badException(node, policy);
  if (excErr) return fail(raw, excErr);
  if (idsOf(node).some((id) => UNKNOWN.has(id.toUpperCase()))) {
    return fail(raw, failureReason(raw, node, policy, entry.scope));
  }

  // Copyleft accepted for named internal binaries only (never distributed).
  if (override?.internalOnly) {
    const leaked = (entry.binaries ?? []).filter((b) => !override.binaries.includes(b));
    if (!(entry.binaries ?? []).length || leaked.length) {
      return fail(raw, `internal-only override for ${entry.name}@${entry.version} leaks into: ${leaked.join(", ") || "(unknown binaries)"}`);
    }
    return { ok: true, chosen: raw, raw, overridden: true, internal: true, reason: override.reason };
  }
  if (override?.binaries?.length) {
    const leaked = (entry.binaries ?? []).filter((b) => !override.binaries.includes(b));
    if (leaked.length) return fail(raw, `override for ${entry.name}@${entry.version} is scoped to ${override.binaries.join(", ")} but it also reaches: ${leaked.join(", ")}`);
  }

  // Build tooling in devDependencies is not distributed; weak copyleft there is tolerated when policy says so.
  const devTool = entry.kind === "dev" && policy.devToolingAllowServerOnly;
  const scope = (exception && entry.scope === "client") || devTool ? "server" : entry.scope;
  const chosen = chooseLicense(node, policy, scope);
  if (!chosen) return fail(raw, failureReason(raw, node, policy, entry.scope), { overridden: Boolean(override) });
  return {
    ok: true,
    chosen: chosen.join(" AND "),
    raw,
    overridden: Boolean(override),
    internal: false,
    exception: Boolean(exception) && entry.scope === "client" && chosen.some((id) => (policy.serverOnly ?? []).includes(id)),
    reason: override?.reason ?? exception?.reason ?? "",
  };
}

const MPL = /(^|[^A-Za-z])MPL-2\.0/;

/**
 * MPL-2.0 is only acceptable unmodified. Fail when an MPL crate comes from a path or git source,
 * is patched or replaced in any Cargo manifest, vendored as a tracked crate, or replaced in go.mod.
 * `cargoManifests` and `goMods` are [{path, text}].
 */
export function checkMplIntegrity(inventory, { cargoManifests = [], goMods = [] } = {}, policy) {
  const mpl = inventory.filter((e) => {
    if (!MPL.test(e.license ?? "")) return false;
    const r = evaluateEntry(e, policy);
    return r.ok && /MPL-2\.0/.test(r.chosen);
  });
  const out = [];
  const add = (entry, reason) =>
    out.push({ ecosystem: entry.ecosystem, area: entry.area, name: entry.name, version: entry.version, license: entry.license, reason });
  for (const e of mpl.filter((x) => x.ecosystem === "cargo")) {
    if (!String(e.source ?? "").startsWith("registry+")) add(e, `MPL-2.0 crate comes from "${e.source}" (path or git): modified or vendored copies are not allowed`);
  }
  const wordIn = (text, name) => new RegExp(`(^|[^A-Za-z0-9_-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_-]|$)`).test(text);
  for (const m of cargoManifests) {
    const sections = m.text.split(/^(?=\s*\[)/m);
    for (const sec of sections) {
      if (/^\s*\[(patch\.[^\]]*|replace)\]/.test(sec)) {
        for (const e of mpl.filter((x) => x.ecosystem === "cargo")) {
          if (wordIn(sec.replace(/^\s*\[[^\]]*\]/, ""), e.name)) add(e, `[patch]/[replace] entry in ${m.path} modifies an MPL-2.0 crate`);
        }
      }
    }
    const pkg = /^\s*\[package\][^[]*?^\s*name\s*=\s*"([^"]+)"/ms.exec(m.text);
    if (pkg) {
      for (const e of mpl.filter((x) => x.ecosystem === "cargo" && x.name === pkg[1])) {
        add(e, `${m.path} is a vendored copy of MPL-2.0 crate ${e.name}`);
      }
    }
  }
  for (const m of goMods) {
    for (const e of mpl.filter((x) => x.ecosystem === "go")) {
      const re = new RegExp(`^\\s*(replace\\s+)?${e.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s+(v\\S+\\s+)?=>`, "m");
      if (/^\s*replace\b/m.test(m.text) && re.test(m.text.replace(/replace\s*\(/g, ""))) add(e, `replace directive in ${m.path} modifies an MPL-2.0 module`);
    }
  }
  return out;
}

/** Cargo manifests outside every declared root (and not under target/ or fixtures/) are an error. */
export function undeclaredCargoRoots(manifestPaths, roots) {
  return manifestPaths
    .filter((p) => !/(^|\/)(target|fixtures|node_modules)\//.test(p))
    .filter((p) => !Object.keys(roots).some((r) => p === `${r}/Cargo.toml` || p.startsWith(`${r}/`)));
}

/** Importers found in the lockfile that policy.importers does not assign a scope. */
export function undeclaredImporters(found, importers) {
  return found.filter((i) => !(i in importers));
}

/** `go install module@version` lines in Dockerfiles must match policy.goImages. */
export function checkDockerGoInstalls(dockerfiles, goImages) {
  const errors = [];
  for (const d of dockerfiles) {
    for (const m of d.text.matchAll(/go install\s+([^\s@]+)@(\S+)/g)) {
      const ok = goImages.some((g) => m[1].startsWith(`${g.module}/`) && m[2] === g.version && g.packages.some((p) => m[1] === `${g.module}/${p}`));
      if (!ok) errors.push(`${d.path}: "go install ${m[1]}@${m[2]}" is not declared in policy.goImages`);
    }
  }
  return errors;
}

/** Check a whole inventory. */
export function checkInventory(inventory, policy) {
  const policyErrors = validatePolicy(policy);
  const results = inventory.map((entry) => ({ entry, result: evaluateEntry(entry, policy) }));
  const violations = results
    .filter((r) => !r.result.ok)
    .map(({ entry, result }) => ({
      ecosystem: entry.ecosystem,
      area: entry.area,
      name: entry.name,
      version: entry.version,
      license: result.raw,
      reason: result.reason,
    }));
  const used = (o) => inventory.some((e) => sameVersion(o, e));
  const staleOverrides = [...(policy.overrides ?? []), ...(policy.clientExceptions ?? [])].filter((o) => !used(o));
  return { violations, results, policyErrors, staleOverrides };
}

// ---------- grammars ----------

const GRAMMAR_PKG = /^(shiki|tm-grammars|@shikijs\/langs|@shikijs\/langs-precompiled)$/;

/**
 * Work out which grammars the client really bundles.
 * inputs: { packages: names in client importers (any kind), imports: module specifiers found in client
 * sources, meta: [{name, license}] from tm-grammars or null, grammarFiles: tmLanguage files found }.
 * Importing shiki (or its bundle entries) bundles every grammar; `shiki/langs/<name>` bundles one.
 */
export function deriveGrammars(inputs) {
  const grammars = [];
  const errors = [];
  const present = (inputs.packages ?? []).some((p) => GRAMMAR_PKG.test(p));
  if (present) {
    const imports = (inputs.imports ?? []).filter((i) => /^(shiki|@shikijs\/langs|tm-grammars)/.test(i));
    const named = new Set();
    let all = imports.length === 0;
    for (const i of imports) {
      const m = /^(?:shiki\/langs|@shikijs\/langs|tm-grammars)\/([^/]+?)(?:\.m?js)?$/.exec(i);
      if (m && m[1] !== "index") named.add(m[1]);
      else all = true;
    }
    if (!inputs.meta) {
      errors.push("a grammar package is installed (shiki/tm-grammars) but tm-grammars licence metadata is unreadable: add tm-grammars so every grammar licence can be checked");
    } else {
      const byName = new Map(inputs.meta.map((g) => [g.name, g.license]));
      const names = all ? [...byName.keys()] : [...named];
      for (const name of names) {
        grammars.push({ name, license: byName.get(name) ?? "NOASSERTION", origin: all ? "shiki (all grammars bundled)" : "shiki (imported)" });
      }
    }
  }
  for (const f of inputs.grammarFiles ?? []) {
    grammars.push({ name: f, license: "NOASSERTION", origin: "grammar file in client sources (declare it in licenses/grammars.json)" });
  }
  return { grammars, errors };
}

export function checkGrammars(config, derived = []) {
  const allow = config.allow ?? [];
  const violations = [];
  const declaredNames = new Set((config.grammars ?? []).map((g) => g.name));
  const list = [
    ...(config.grammars ?? []),
    // derived grammar files may be declared by path; derived shiki grammars are judged by their own licence
    ...derived.filter((g) => !(g.origin?.startsWith("grammar file") && declaredNames.has(g.name))),
  ];
  for (const g of list) {
    const lic = String(g.license ?? "").trim();
    if (!lic || UNKNOWN.has(lic.toUpperCase())) {
      violations.push({ name: g.name, license: lic || "(none)", reason: "unknown grammar licence (NOASSERTION fails)" });
    } else if (!allow.includes(lic)) {
      const why = COPYLEFT.test(lic) ? "copyleft grammar" : "grammar licence is not on the grammar allowlist";
      violations.push({ name: g.name, license: lic, reason: why });
    }
  }
  return violations;
}

// ---------- licence text detection (Go modules carry no SPDX metadata) ----------

/**
 * Identify a licence text. Long licences are identified by their title near the top, short ones by their
 * grant sentence. Anything that matches zero or several licences is NOASSERTION: a GPL text that
 * merely mentions Apache or MIT is not ambiguous (title wins), a file with two grants is.
 */
export function detectLicense(text) {
  const t = text.replace(/\s+/g, " ").toLowerCase();
  const head = t.slice(0, 600);
  const has = (s) => t.includes(s);
  const found = [];
  if (head.includes("mozilla public license") && head.includes("2.0")) found.push("MPL-2.0");
  if (head.includes("eclipse public license") && head.includes("2.0")) found.push("EPL-2.0");
  if (head.includes("apache license") && head.includes("version 2.0")) found.push("Apache-2.0");
  if (head.includes("gnu affero general public license")) found.push("AGPL-3.0");
  else if (head.includes("gnu lesser general public license")) found.push("LGPL-3.0");
  else if (head.includes("gnu general public license")) found.push(head.includes("version 2, june 1991") ? "GPL-2.0" : "GPL-3.0");
  if (has("this is free and unencumbered software released into the public domain")) found.push("Unlicense");
  if (has("permission is hereby granted, free of charge, to any person obtaining a copy")) found.push("MIT");
  if (has("redistribution and use in source and binary forms")) {
    found.push(has("neither the name") || has("endorse or promote") ? "BSD-3-Clause" : "BSD-2-Clause");
  }
  if (has("permission to use, copy, modify, and/or distribute this software for any purpose with or without fee")) {
    found.push(has("copyright notice and this permission notice appear") ? "ISC" : "0BSD");
  }
  return found.length === 1 ? found[0] : "NOASSERTION";
}

/** Copyright lines of a licence text, without the unfilled Apache appendix template. */
export function extractCopyright(text) {
  const lines = text
    .split("\n")
    .map((l) => l.replace(/^[\s*#/-]+/, "").trim())
    .filter((l) => /^(copyright\b|\(c\)|©)/i.test(l))
    .filter((l) => !/\[yyyy\]|\{yyyy\}|<year>|owner\]/i.test(l) && /\d{4}|\(c\)|©/i.test(l));
  return [...new Set(lines)].slice(0, 6);
}

// ---------- notices page ----------

const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const normText = (s) => s.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();

const identity = (e) => [e.ecosystem, e.name, e.version, e.source ?? ""].join("\0");

/** Merge entries of one package from the same source seen in several areas. Internal tools are not listed. */
export function mergeInventory(inventory, policy) {
  const byKey = new Map();
  for (const e of inventory) {
    if (e.kind === "dev") continue; // build tooling that is not copied into the product
    if (policy && evaluateEntry(e, policy).internal) continue; // internal ops tools are never distributed
    const prev = byKey.get(identity(e));
    if (!prev) byKey.set(identity(e), { ...e });
    else if (e.scope === "client") prev.scope = "client";
  }
  return [...byKey.values()].sort(
    (a, b) =>
      cmp(a.ecosystem, b.ecosystem) ||
      cmp(a.name.toLowerCase(), b.name.toLowerCase()) ||
      cmp(a.name, b.name) ||
      cmp(a.version, b.version) ||
      cmp(a.source ?? "", b.source ?? ""),
  );
}

const ECO = { npm: "npm", cargo: "Rust crate", go: "Go module", asset: "Studio asset" };

function sourceLink(e) {
  const n = encodeURIComponent(e.name).replace(/%2F/g, "/");
  if (e.ecosystem === "cargo") return `https://docs.rs/crate/${n}/${e.version}/source/`;
  if (e.ecosystem === "go") return `https://pkg.go.dev/${e.name}@${e.version}`;
  return `https://www.npmjs.com/package/${e.name}/v/${e.version}`;
}

/**
 * Deterministic HTML: sorted by code point, no timestamps, no host paths.
 * opts.texts: canonical SPDX texts by id (licenses/texts), used only when a package ships no licence file.
 * opts.grammars: derived + declared grammar list. Throws when a required text is missing.
 */
export function renderNotices(inventory, policy, opts = {}) {
  const canonicalTexts = opts.texts ?? {};
  const entries = mergeInventory(inventory, policy).map((e) => {
    const r = evaluateEntry(e, policy);
    let texts = (e.licenseTexts ?? []).map((t) => normText(t.text)).filter(Boolean);
    let standard = false;
    if (!texts.length) {
      standard = true;
      texts = r.chosen.split(" AND ").map((id) => {
        const base = id.split(" WITH ")[0];
        const t = canonicalTexts[base];
        if (!t) throw new Error(`no licence file for ${e.name}@${e.version} and no canonical text licenses/texts/${base}.txt`);
        return normText(t);
      });
    }
    const notices = (e.notices ?? []).map((t) => normText(t.text)).filter(Boolean);
    let copyright = e.copyright?.length ? e.copyright : [...new Set(texts.flatMap(extractCopyright))].slice(0, 4);
    if (!standard && !copyright.length && e.author) copyright = [`Author: ${e.author}`];
    if (standard) copyright = e.author ? [`Author: ${e.author}`] : [];
    return { e, r, texts, standard, notices, copyright };
  });

  const textIds = new Map();
  const textList = [];
  const idOf = (text) => {
    if (!textIds.has(text)) {
      textIds.set(text, textList.length + 1);
      textList.push(text);
    }
    return textIds.get(text);
  };
  const needsSource = (r) => /MPL-2\.0|EPL-2\.0/.test(r.chosen ?? "");

  const rows = entries
    .map(({ e, r, texts, standard, copyright }) => {
      const refs = [...new Set(texts.map(idOf))].map((n) => `<a href="#t${n}">text ${n}</a>`).join(", ");
      const lic = r.chosen && r.chosen !== r.raw ? `${esc(r.raw)} (used under ${esc(r.chosen)})` : esc(r.raw);
      const sourceUrl = e.ecosystem === "asset" ? e.sourceUrl : needsSource(r) ? sourceLink(e) : null;
      const src = sourceUrl ? `<br>Source: <a href="${esc(sourceUrl)}">${esc(sourceUrl)}</a>${needsSource(r) ? " (unmodified)" : ""}` : "";
      return `<tr><td>${esc(e.name)}</td><td>${esc(e.version)}</td><td>${esc(ECO[e.ecosystem] ?? e.ecosystem)}</td><td>${lic}${src}</td><td>${
        copyright.length ? copyright.map(esc).join("<br>") : "not stated"
      }</td><td>${refs}${standard ? " (standard SPDX text; the package ships no licence file)" : ""}</td></tr>`;
    })
    .join("\n");

  const noticeSections = entries
    .filter((x) => x.notices.length)
    .map(({ e, notices }) => `<h3>${esc(e.name)} ${esc(e.version)}</h3>\n${notices.map((n) => `<pre>${esc(n)}</pre>`).join("\n")}`)
    .join("\n");

  const users = new Map();
  for (const { e, texts } of entries) for (const t of texts) (users.get(t) ?? users.set(t, []).get(t)).push(`${e.name} ${e.version}`);
  const textSections = textList
    .map((t, i) => {
      const who = users.get(t);
      const list = who.length > 6 ? `${who.slice(0, 6).join(", ")} and ${who.length - 6} more` : who.join(", ");
      return `<section id="t${i + 1}"><h3>Licence text ${i + 1}</h3><p class="who">${esc(list)}</p><pre>${esc(t)}</pre></section>`;
    })
    .join("\n");

  const grammars = [...(opts.grammars ?? [])].sort((a, b) => cmp(a.name, b.name));
  const grammarSection = grammars.length
    ? `<h2>Syntax grammars</h2>\n<table>\n<thead><tr><th>Grammar</th><th>Licence</th></tr></thead>\n<tbody>\n${grammars
        .map((g) => `<tr><td>${esc(g.name)}</td><td>${esc(g.license)}</td></tr>`)
        .join("\n")}\n</tbody>\n</table>\n`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Open-source notices</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1c1c1e;--line:#d8d8dc;--code:#f4f4f6}
@media (prefers-color-scheme:dark){:root{--bg:#131316;--fg:#ececf0;--line:#3a3a40;--code:#1d1d22}}
body{margin:0 auto;max-width:72rem;padding:1.5rem 1rem 4rem;font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
table{border-collapse:collapse;width:100%;font-size:13px}
th,td{border:1px solid var(--line);padding:.35rem .5rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}
pre{background:var(--code);padding:.75rem;overflow-x:auto;white-space:pre-wrap;font-size:12px}
.who{font-size:13px;opacity:.8}
a{color:inherit}
</style>
</head>
<body>
<h1>Open-source notices</h1>
<p>Duolify includes the ${entries.length} third-party packages listed below. Each is used under the licence shown, and its copyright notice and licence text follow. This page is generated from the lockfiles by <code>mise run licenses:notices</code>; do not edit it by hand.</p>
<h2>Packages</h2>
<table>
<thead><tr><th>Package</th><th>Version</th><th>Kind</th><th>Licence</th><th>Copyright</th><th>Licence text</th></tr></thead>
<tbody>
${rows}
</tbody>
</table>
${grammarSection}${noticeSections ? `<h2>NOTICE files</h2>\n${noticeSections}\n` : ""}<h2>Licence texts</h2>
${textSections}
</body>
</html>
`;
}
