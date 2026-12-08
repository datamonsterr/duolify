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

function tokenize(expr) {
  return expr.match(/\(|\)|[^\s()]+/g) ?? [];
}

/** Parse into {id}|{op:"OR"|"AND",args}. "X WITH Y" becomes the single id "X WITH Y". */
export function parseExpression(expr) {
  const toks = tokenize(expr);
  let i = 0;
  const parseOr = () => {
    const args = [parseAnd()];
    while (toks[i]?.toUpperCase() === "OR") {
      i++;
      args.push(parseAnd());
    }
    return args.length === 1 ? args[0] : { op: "OR", args };
  };
  const parseAnd = () => {
    const args = [parseAtom()];
    while (toks[i]?.toUpperCase() === "AND") {
      i++;
      args.push(parseAtom());
    }
    return args.length === 1 ? args[0] : { op: "AND", args };
  };
  const parseAtom = () => {
    const t = toks[i++];
    if (t === undefined) throw new Error(`bad licence expression: "${expr}"`);
    if (t === "(") {
      const node = parseOr();
      if (toks[i++] !== ")") throw new Error(`unbalanced parentheses: "${expr}"`);
      return node;
    }
    let id = t;
    if (toks[i]?.toUpperCase() === "WITH") {
      id = `${t} WITH ${toks[i + 1]}`;
      i += 2;
    }
    return { id };
  };
  const tree = parseOr();
  if (i !== toks.length) throw new Error(`bad licence expression: "${expr}"`);
  return tree;
}

/** Every licence id mentioned in an expression. */
export function idsOf(node) {
  return node.id ? [node.id] : node.args.flatMap(idsOf);
}

// ---------- policy ----------

export function validatePolicy(policy) {
  const errors = [];
  for (const [i, o] of (policy.overrides ?? []).entries()) {
    for (const k of ["ecosystem", "name", "license", "reason", "reviewed"]) {
      if (!o[k] || !String(o[k]).trim()) errors.push(`overrides[${i}] (${o.name ?? "?"}): "${k}" is required`);
    }
  }
  return errors;
}

function canonical(id, policy) {
  const all = [...policy.allow, ...(policy.serverOnly ?? [])];
  const lower = id.toLowerCase();
  return all.find((a) => a.toLowerCase() === lower) ?? id.replace(/\+$/, "");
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

function overrideFor(entry, policy) {
  return (policy.overrides ?? []).find(
    (o) =>
      o.ecosystem === entry.ecosystem &&
      o.name === entry.name &&
      (!o.version || o.version === entry.version),
  );
}

function failureReason(raw, node, policy, scope) {
  if (UNKNOWN.has(String(raw).trim().toUpperCase())) {
    return `unknown licence "${raw}": add a reviewed override with a reason to licenses/policy.json`;
  }
  const ids = idsOf(node).map((i) => canonical(i, policy));
  const bad = ids.filter((id) => COPYLEFT.test(id));
  if (bad.length) return `copyleft licence ${bad.join(", ")} (no allowed alternative)`;
  const serverOnly = ids.filter((id) => (policy.serverOnly ?? []).includes(id));
  if (serverOnly.length && scope === "client") {
    return `${serverOnly.join(", ")} is allowed server side only, but this ships in the client`;
  }
  return `licence "${raw}" is not on the allowlist`;
}

/** Evaluate one inventory entry. */
export function evaluateEntry(entry, policy) {
  const override = overrideFor(entry, policy);
  const raw = override ? override.license : entry.license;
  let node;
  try {
    node = parseExpression(normaliseExpression(raw, policy.aliases));
  } catch (e) {
    return { ok: false, chosen: null, raw, overridden: Boolean(override), reason: e.message };
  }
  if (!override && idsOf(node).some((id) => UNKNOWN.has(id.toUpperCase()))) {
    return { ok: false, chosen: null, raw, overridden: false, reason: failureReason(raw, node, policy, entry.scope) };
  }
  const chosen = chooseLicense(node, policy, entry.scope);
  if (!chosen) {
    return {
      ok: false,
      chosen: null,
      raw,
      overridden: Boolean(override),
      reason: failureReason(raw, node, policy, entry.scope),
    };
  }
  return { ok: true, chosen: chosen.join(" AND "), raw, overridden: Boolean(override), reason: override?.reason ?? "" };
}

/** Check a whole inventory. Returns {violations, results, policyErrors, staleOverrides}. */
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
  const staleOverrides = (policy.overrides ?? []).filter(
    (o) => !inventory.some((e) => e.ecosystem === o.ecosystem && e.name === o.name && (!o.version || o.version === e.version)),
  );
  return { violations, results, policyErrors, staleOverrides };
}

// ---------- grammars ----------

export function checkGrammars(config) {
  const allow = config.allow ?? [];
  const violations = [];
  for (const g of config.grammars ?? []) {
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

export function detectLicense(text) {
  const t = text.replace(/\s+/g, " ").toLowerCase();
  const has = (s) => t.includes(s);
  // MPL, EPL and Apache first: the MPL text names the GNU licences as "Secondary Licenses".
  if (has("mozilla public license") && has("version 2.0")) return "MPL-2.0";
  if (has("eclipse public license") && has("2.0")) return "EPL-2.0";
  if (has("apache license") && has("version 2.0")) return "Apache-2.0";
  if (has("gnu affero general public license")) return "AGPL-3.0";
  if (has("gnu lesser general public license")) return "LGPL-3.0";
  if (has("gnu general public license")) return has("version 2, june 1991") ? "GPL-2.0" : "GPL-3.0";
  if (has("this is free and unencumbered software released into the public domain")) return "Unlicense";
  if (has("permission is hereby granted, free of charge, to any person obtaining a copy")) return "MIT";
  if (has("redistribution and use in source and binary forms")) {
    return has("neither the name") || has("endorse or promote") ? "BSD-3-Clause" : "BSD-2-Clause";
  }
  if (has("permission to use, copy, modify, and/or distribute this software for any purpose with or without fee")) {
    return has("copyright notice and this permission notice appear") ? "ISC" : "0BSD";
  }
  return "NOASSERTION";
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

/** Merge entries of one package seen in several areas (e.g. edge and client). */
export function mergeInventory(inventory) {
  const byKey = new Map();
  for (const e of inventory) {
    const key = `${e.ecosystem}\0${e.name}\0${e.version}`;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, { ...e });
    } else if (e.scope === "client") {
      prev.scope = "client";
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      a.ecosystem.localeCompare(b.ecosystem) ||
      a.name.toLowerCase().localeCompare(b.name.toLowerCase()) ||
      a.version.localeCompare(b.version),
  );
}

const noFile = (chosen) =>
  chosen
    ? `no licence file in the package; standard terms: ${chosen
        .split(" AND ")
        .map((id) => `<a href="https://spdx.org/licenses/${esc(id.split(" WITH ")[0])}.html">${esc(id)}</a>`)
        .join(", ")}`
    : "no licence file in the package";

const ECO = { npm: "npm", cargo: "Rust crate", go: "Go module" };

/** Deterministic HTML: sorted, no timestamps, no host paths. */
export function renderNotices(inventory, policy) {
  const entries = mergeInventory(inventory).map((e) => {
    const r = evaluateEntry(e, policy);
    const texts = (e.licenseTexts ?? []).map((t) => normText(t.text)).filter(Boolean);
    const notices = (e.notices ?? []).map((t) => normText(t.text)).filter(Boolean);
    let copyright = e.copyright?.length ? e.copyright : [...new Set(texts.flatMap(extractCopyright))].slice(0, 4);
    if (!copyright.length && e.author) copyright = [`Author: ${e.author}`];
    return { e, r, texts, notices, copyright };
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

  const rows = entries
    .map(({ e, r, texts, copyright }) => {
      const refs = [...new Set(texts.map(idOf))].map((n) => `<a href="#t${n}">text ${n}</a>`).join(", ");
      const lic = r.chosen && r.chosen !== r.raw ? `${esc(r.raw)} (used under ${esc(r.chosen)})` : esc(r.raw);
      return `<tr><td>${esc(e.name)}</td><td>${esc(e.version)}</td><td>${esc(ECO[e.ecosystem] ?? e.ecosystem)}</td><td>${lic}</td><td>${
        copyright.length ? copyright.map(esc).join("<br>") : "not stated"
      }</td><td>${refs || noFile(r.chosen)}</td></tr>`;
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
${noticeSections ? `<h2>NOTICE files</h2>\n${noticeSections}\n` : ""}<h2>Licence texts</h2>
${textSections}
</body>
</html>
`;
}
