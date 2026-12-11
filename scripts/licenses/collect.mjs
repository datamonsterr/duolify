// Collectors: turn each shipped ecosystem into inventory entries
// { ecosystem, area, scope, kind, source, name, version, license, licenseSource, binaries?, homepage?, author?,
//   licenseTexts[], notices[] }.
//   kind: "prod" (shipped), "dev" (client dev dependency: gated, not listed) or "public" (dev package copied into public/).
//   licenseSource: "declared" (package metadata), "detected" (Go licence text) or "none".
// Sources are lockfile-resolved packages on disk: pnpm store (licenses:fetch), cargo registry, Go module cache.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { deriveGrammars, detectLicense, undeclaredCargoRoots, undeclaredImporters } from "./lib.mjs";

const LICENSE_FILE = /^(licen[cs]e|copying|unlicen[cs]e)([-._].*)?$/i;
const SOURCE_FILE = /\.(go|py|js|mjs|cjs|ts|rs|c|h|cc|cpp|java|json|yml|yaml|toml|sh)$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;

const run = (cmd, args, cwd, env = {}, quiet = false) =>
  execFileSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", quiet ? "ignore" : "inherit"] });

const git = (root, ...args) => run("git", args, root).split("\n").filter(Boolean);

/** License and NOTICE files directly inside a package directory, sorted by name. */
export function readTexts(dir) {
  const licenseTexts = [];
  const notices = [];
  if (!dir || !existsSync(dir)) return { licenseTexts, notices };
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (!statSync(p).isFile()) continue;
    if (SOURCE_FILE.test(f)) continue; // e.g. license.go, licenseheaders.py
    const base = f.replace(/\.(md|txt|markdown)$/i, "");
    if (NOTICE_FILE.test(base)) notices.push({ file: f, text: readFileSync(p, "utf8") });
    else if (LICENSE_FILE.test(base)) licenseTexts.push({ file: f, text: readFileSync(p, "utf8") });
  }
  return { licenseTexts, notices };
}

/** Third-party assets compiled into learner Studio slides, tracked with their upstream metadata. */
export function studioVendorEntries(root) {
  const vendorRoot = join(root, "engine/studio/vendor");
  if (!existsSync(vendorRoot)) return { entries: [], problems: [] };
  const entries = [];
  const problems = [];
  for (const folder of readdirSync(vendorRoot).sort()) {
    const dir = join(vendorRoot, folder);
    if (!statSync(dir).isDirectory()) continue;
    const metadataPath = join(dir, "vendor.json");
    if (!existsSync(metadataPath)) {
      problems.push(`engine/studio/vendor/${folder} is missing vendor.json`);
      continue;
    }
    let meta;
    try {
      meta = JSON.parse(readFileSync(metadataPath, "utf8"));
    } catch (error) {
      problems.push(`engine/studio/vendor/${folder}/vendor.json is invalid JSON: ${error.message}`);
      continue;
    }
    const required = ["name", "version", "license", "sourceUrl"];
    const missing = required.filter((key) => typeof meta[key] !== "string" || !meta[key].trim());
    if (meta.copyright === undefined || meta.copyright === null || meta.copyright === "" || (Array.isArray(meta.copyright) && meta.copyright.length === 0)) missing.push("copyright");
    if (missing.length) {
      problems.push(`engine/studio/vendor/${folder}/vendor.json is missing ${missing.join(", ")}`);
      continue;
    }
    if (folder !== `${meta.name}-${meta.version}`) {
      problems.push(`engine/studio/vendor/${folder} must match vendor.json name-version (${meta.name}-${meta.version})`);
      continue;
    }
    if (!/^https:\/\//.test(meta.sourceUrl)) {
      problems.push(`engine/studio/vendor/${folder}/vendor.json sourceUrl must be an https URL`);
      continue;
    }
    const { licenseTexts, notices } = readTexts(dir);
    if (!licenseTexts.length) {
      problems.push(`engine/studio/vendor/${folder} is missing a LICENSE file`);
      continue;
    }
    const copyright = Array.isArray(meta.copyright) ? meta.copyright : [meta.copyright];
    if (!copyright.every((value) => typeof value === "string" && value.trim())) {
      problems.push(`engine/studio/vendor/${folder}/vendor.json copyright must be a string or non-empty string array`);
      continue;
    }
    entries.push({
      ecosystem: "asset", area: "engine/studio", scope: "client", kind: "prod", source: meta.sourceUrl,
      sourceUrl: meta.sourceUrl, name: meta.name, version: String(meta.version), license: meta.license,
      licenseSource: "declared", copyright, licenseTexts, notices,
    });
  }
  return { entries, problems };
}

// ---------- pnpm lockfile (no YAML dependency: the pieces we need have a fixed shape) ----------

/** The workspace document of pnpm-lock.yaml (the last one; an earlier one holds pnpm's own tooling). */
function mainDoc(lockText) {
  const parts = lockText.split(/^---\n/m);
  return parts[parts.length - 1];
}

const section = (doc, name) => {
  const m = new RegExp(`^${name}:\\n([\\s\\S]*?)(?=^\\S|(?![\\s\\S]))`, "m").exec(doc);
  return m ? m[1] : "";
};

export function lockImporters(lockText) {
  return [...section(mainDoc(lockText), "importers").matchAll(/^ {2}(\S[^:]*):/gm)].map((m) => m[1]);
}

/** name@version keys of the lockfile's `packages:` section. */
export function lockPackages(lockText) {
  return [...section(mainDoc(lockText), "packages").matchAll(/^ {2}'?([^\s'][^'\n]*?)'?:\s*$/gm)].map((m) => m[1]);
}

/** Union of os, cpu and libc values named in the lockfile, so licences of every platform variant can be read. */
export function lockPlatforms(lockText) {
  const vals = (key) => [...new Set([...section(mainDoc(lockText), "packages").matchAll(new RegExp(`^ {4}${key}: \\[([^\\]]*)\\]`, "gm"))].flatMap((m) => m[1].split(",").map((x) => x.trim()).filter(Boolean)))].sort();
  return { os: vals("os"), cpu: vals("cpu"), libc: vals("libc") };
}

// ---------- npm (pnpm) ----------

const unquote = (k) => k.replace(/^'(.*)'$/, "$1");
const baseKey = (k) => k.replace(/\(.*$/, "");
const splitKey = (k) => {
  const i = baseKey(k).lastIndexOf("@");
  return { name: k.slice(0, i), version: baseKey(k).slice(i + 1) };
};

/** Dependency value of a lockfile entry to a snapshot key, or null for link:/file: workspace references. */
function depKey(name, value) {
  const v = unquote(value.trim());
  if (/^(link|file|workspace):/.test(v) || /^https?:/.test(v)) return null;
  return /^[0-9]/.test(v) ? `${name}@${v}` : v; // an npm alias stores "realname@version"
}

/**
 * Importers (prod, dev) and the snapshot dependency graph of the workspace document. The pieces needed have a
 * fixed shape, so no YAML library is required.
 */
export function parseLockGraph(lockText) {
  const doc = mainDoc(lockText);
  const importers = new Map();
  let imp = null;
  let sect = null;
  let dep = null;
  for (const line of section(doc, "importers").split("\n")) {
    let m;
    if ((m = /^ {2}(\S[^:]*):/.exec(line))) {
      imp = { prod: [], dev: [] };
      importers.set(m[1], imp);
      sect = dep = null;
    } else if ((m = /^ {4}(dependencies|devDependencies|optionalDependencies):/.exec(line))) {
      sect = m[1] === "devDependencies" ? "dev" : "prod";
      dep = null;
    } else if ((m = /^ {6}(\S.*?):\s*$/.exec(line)) && imp && sect) {
      dep = unquote(m[1]);
    } else if ((m = /^ {8}version:\s*(.+)$/.exec(line)) && imp && sect && dep) {
      const k = depKey(dep, m[1]);
      if (k) imp[sect].push(k);
    }
  }
  const snapshots = new Map();
  let key = null;
  let inDeps = false;
  for (const line of section(doc, "snapshots").split("\n")) {
    let m;
    if ((m = /^ {2}(\S.*?):(?:\s*\{\})?\s*$/.exec(line))) {
      key = unquote(m[1]);
      snapshots.set(key, []);
      inDeps = false;
    } else if (/^ {4}(dependencies|optionalDependencies):/.test(line)) inDeps = true;
    else if (/^ {4}\S/.test(line)) inDeps = false;
    else if (inDeps && key && (m = /^ {6}(\S.*?):\s+(.+)$/.exec(line))) {
      const k = depKey(unquote(m[1]), m[2]);
      if (k) snapshots.get(key).push(k);
    }
  }
  return { importers, snapshots };
}

/** name@version keys reachable from the roots. */
export function reach(roots, snapshots) {
  const seen = new Set();
  const stack = [...roots];
  while (stack.length) {
    const k = stack.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    for (const d of snapshots.get(k) ?? []) stack.push(d);
  }
  return [...seen].map(baseKey);
}

/** Declared licence of a package.json: the `license` / `licenses` field only, never an inferred one. */
export function declaredLicense(pkg) {
  if (typeof pkg.license === "string" && pkg.license.trim()) return pkg.license.trim();
  if (pkg.license?.type) return String(pkg.license.type);
  if (Array.isArray(pkg.licenses) && pkg.licenses.length) {
    return pkg.licenses.map((l) => (typeof l === "string" ? l : l.type)).filter(Boolean).join(" OR ");
  }
  return null;
}

function defaultReadPkg(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  } catch {
    return null;
  }
}

/** Locate installed packages in node_modules/.pnpm by name@version (peer-suffixed copies are identical). */
export function pnpmLocator(root) {
  const store = join(root, "node_modules/.pnpm");
  const dirs = existsSync(store) ? readdirSync(store).sort() : [];
  return (name, version) => {
    const prefix = `${name.replace("/", "+")}@${version}`;
    const d = dirs.find((x) => x === prefix || x.startsWith(`${prefix}_`) || x.startsWith(`${prefix}(`));
    return d ? join(store, d, "node_modules", name) : null;
  };
}

/** name@version to integrity from the lockfile `packages:` section ("" when the resolution has none). */
export function lockIntegrity(lockText) {
  const out = new Map();
  let key = null;
  for (const line of section(mainDoc(lockText), "packages").split("\n")) {
    let m;
    if ((m = /^ {2}(\S.*?):\s*$/.exec(line))) {
      key = unquote(m[1]);
      out.set(key, "");
    } else if (key && (m = /^ {4}resolution:.*integrity:\s*([^,}\s]+)/.exec(line))) out.set(key, m[1]);
  }
  return out;
}

/**
 * Pure and filesystem-free: which package is reachable from which importer, as prod, dev or public asset.
 * Derived from the lockfile only, so it does not depend on the installing host.
 */
export function npmPlan(lockText, policy) {
  const { importers, snapshots } = parseLockGraph(lockText);
  const integrity = lockIntegrity(lockText);
  const problems = undeclaredImporters([...importers.keys()], policy.importers).map(
    (i) => `pnpm importer "${i}" has no scope in policy.importers (client or server)`,
  );
  const publicNames = new Set((policy.publicAssets ?? []).filter((a) => a.ecosystem === "npm").map((a) => a.name));
  const plan = [];
  for (const [importer, { prod, dev }] of importers) {
    const scope = policy.importers[importer];
    if (!scope) continue;
    const prodSet = new Set(reach(prod, snapshots));
    const devSet = scope === "client" ? new Set(reach(dev, snapshots).filter((k) => !prodSet.has(k))) : new Set();
    for (const [set, kind] of [[prodSet, "prod"], [devSet, "dev"]]) {
      for (const key of [...set].sort()) {
        const { name, version } = splitKey(key);
        plan.push({
          area: importer,
          scope,
          kind: kind === "dev" && publicNames.has(name) ? "public" : kind,
          name,
          version,
          integrity: integrity.get(`${name}@${version}`) ?? "",
        });
      }
    }
  }
  return { plan, problems };
}

/** Entries for every planned package, with metadata and licence files read from the installed copy. */
export function npmFromLock(lockText, policy, locate, readDir = readTexts, readPkg = defaultReadPkg) {
  const { plan, problems } = npmPlan(lockText, policy);
  const entries = [];
  const missing = [];
  for (const p of plan) {
    const dir = locate(p.name, p.version);
    const meta = dir ? readPkg(dir) : null;
    if (!meta) {
      missing.push(`${p.name}@${p.version}`);
      continue;
    }
    const license = declaredLicense(meta);
    entries.push({
      ecosystem: "npm",
      area: p.area,
      scope: p.scope,
      kind: p.kind,
      source: "npm",
      integrity: p.integrity,
      name: p.name,
      version: p.version,
      license: license ?? "NOASSERTION",
      licenseSource: license ? "declared" : "none",
      homepage: meta.homepage,
      author: typeof meta.author === "string" ? meta.author : meta.author?.name,
      dir,
      ...readDir(dir),
    });
  }
  if (missing.length) {
    problems.push(`${missing.length} lockfile package(s) are not installed (run mise run licenses:fetch): ${[...new Set(missing)].slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""}`);
  }
  return { entries, problems };
}

export function collectNpm(root, policy) {
  return npmFromLock(readFileSync(join(root, "pnpm-lock.yaml"), "utf8"), policy, pnpmLocator(root));
}

// ---------- cargo ----------

const isProcMacro = (p) => (p?.targets ?? []).some((t) => (t.kind ?? []).includes("proc-macro"));

/** Registry packages of a Cargo.lock: [{name, version, source, checksum}] (path members have no source). */
export function parseCargoLock(text) {
  return text
    .split(/^\[\[package\]\]\n/m)
    .slice(1)
    .map((b) => ({
      name: /^name = "([^"]+)"/m.exec(b)?.[1],
      version: /^version = "([^"]+)"/m.exec(b)?.[1],
      source: /^source = "([^"]+)"/m.exec(b)?.[1] ?? "",
      checksum: /^checksum = "([^"]+)"/m.exec(b)?.[1] ?? "",
    }))
    .filter((p) => p.source);
}

/** Pure: cargo metadata JSON to entries, following normal (runtime) dependency edges from workspace members. */
export function cargoEntries(meta, area, scope, readDir = readTexts, checksums = new Map()) {
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const seen = new Set();
  const stack = [...meta.workspace_members];
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const d of nodes.get(id)?.deps ?? []) {
      // Normal edges only; proc-macro crates (and what only they pull in) run at compile time and are not shipped.
      if ((d.dep_kinds ?? []).some((k) => k.kind === null) && !isProcMacro(byId.get(d.pkg))) stack.push(d.pkg);
    }
  }
  const members = new Set(meta.workspace_members);
  return [...seen]
    .filter((id) => !members.has(id))
    .map((id) => byId.get(id))
    .map((p) => ({
      ecosystem: "cargo",
      area,
      scope,
      kind: "prod",
      source: p.source ?? "path",
      integrity: checksums.get(`${p.name}@${p.version}`) ?? "",
      name: p.name,
      version: p.version,
      license: p.license ?? "NOASSERTION",
      licenseSource: p.license ? "declared" : "none",
      homepage: p.homepage ?? p.repository ?? undefined,
      author: (p.authors ?? []).join(", ") || undefined,
      ...readDir(dirname(p.manifest_path)),
    }));
}

/** Cheap, tool-free facts about Cargo: manifests, roots outside the policy. Used by the live and snapshot checks. */
export function cargoSurvey(root, policy) {
  const manifests = git(root, "ls-files", "--", "*Cargo.toml");
  const problems = undeclaredCargoRoots(manifests, policy.cargoRoots).map((m) => `Cargo manifest ${m} is outside every root in policy.cargoRoots`);
  const cargoManifests = manifests
    .filter((m) => !/(^|\/)(target|fixtures|node_modules)\//.test(m))
    .map((m) => ({ path: m, text: readFileSync(join(root, m), "utf8") }));
  return { problems, cargoManifests };
}

export function collectCargo(root, policy) {
  const { problems, cargoManifests } = cargoSurvey(root, policy);
  const entries = Object.entries(policy.cargoRoots).flatMap(([dir, scope]) => {
    const meta = JSON.parse(
      run("cargo", ["metadata", "--locked", "--all-features", "--format-version", "1", "--manifest-path", join(root, dir, "Cargo.toml")], root),
    );
    const sums = new Map(parseCargoLock(readFileSync(join(root, dir, "Cargo.lock"), "utf8")).map((p) => [`${p.name}@${p.version}`, p.checksum]));
    return cargoEntries(meta, dir, scope, readTexts, sums);
  });
  return { entries, problems, cargoManifests };
}

// ---------- go ----------

/** Pure: lines "path<TAB>version<TAB>dir" to entries. Licence is detected from the module's licence files. */
export function goEntries(lines, area, scope, binary, readDir = readTexts) {
  return lines
    .filter(Boolean)
    .map((line) => {
      const [name, version, dir] = line.split("\t");
      const texts = readDir(dir);
      const detected = [...new Set(texts.licenseTexts.map((t) => detectLicense(t.text)))];
      return {
        ecosystem: "go",
        area,
        scope,
        kind: "prod",
        source: "go",
        name,
        version,
        license: detected.length ? detected.join(" AND ") : "NOASSERTION",
        licenseSource: detected.length ? "detected" : "none",
        binaries: [binary],
        ...texts,
      };
    });
}

/** go.mod `go` / `toolchain` directive: the committed source of the Go version shown on the notices page. */
export function goVersionFromMod(text) {
  const tool = /^toolchain\s+go(\S+)/m.exec(text);
  const dir = /^go\s+(\S+)/m.exec(text);
  const v = tool?.[1] ?? dir?.[1];
  if (!v) throw new Error("services/api/go.mod has no go or toolchain directive");
  return v;
}

/** Merge per-binary module lists: same module@version keeps one entry listing every binary that links it. */
export function mergeGo(entries) {
  const byKey = new Map();
  for (const e of entries) {
    const k = `${e.name}@${e.version}`;
    const prev = byKey.get(k);
    if (prev) prev.binaries = [...new Set([...prev.binaries, ...e.binaries])].sort();
    else byKey.set(k, { ...e });
  }
  return [...byKey.values()];
}

/** module@version to its h1 hash from go.sum (module zip hash, not the go.mod one). */
export function goSumIntegrity(text) {
  const out = new Map();
  for (const l of text.split("\n")) {
    const m = /^(\S+) (\S+) (h1:\S+)$/.exec(l);
    if (m && !m[2].endsWith("/go.mod")) out.set(`${m[1]}@${m[2]}`, m[3]);
  }
  return out;
}

/** Cheap, tool-free facts about Go: go.mod, a tracked vendor dir, Dockerfiles. */
export function goSurvey(root) {
  const dir = join(root, "services/api");
  const problems = [];
  const goMods = [{ path: "services/api/go.mod", text: readFileSync(join(dir, "go.mod"), "utf8") }];
  if (git(root, "ls-files", "--", "services/api/vendor/modules.txt").length) {
    problems.push("services/api/vendor is tracked: vendored Go modules can hide modifications to MPL-2.0 code");
  }
  const dockerfiles = git(root, "ls-files", "--", "*Dockerfile*")
    .filter((p) => !p.endsWith("ignore"))
    .map((p) => ({ path: p, text: readFileSync(join(root, p), "utf8") }));
  return { problems, goMods, dockerfiles };
}

/**
 * Third-party modules each cmd/* binary imports, directly or through the module's own packages. Needs only the
 * go tool and go.mod (no module download): `go list -e` reads the main module's sources. Any change here means
 * the shipped module set may have changed, so the snapshot fingerprint includes it.
 */
export function goImportGraph(root) {
  const dir = join(root, "services/api");
  const env = { GOOS: "linux", GOARCH: "amd64", CGO_ENABLED: "0", GOFLAGS: "-mod=readonly", GOPROXY: "off" };
  const mod = readFileSync(join(dir, "go.mod"), "utf8");
  const self = /^module\s+(\S+)/m.exec(mod)[1];
  const required = [...mod.matchAll(/^\s*(?:require\s+)?([^\s()]+\.[^\s()]+)\s+v\S+/gm)].map((m) => m[1]).sort((a, b) => b.length - a.length);
  const pkgs = new Map();
  for (const l of run("go", ["list", "-e", "-f", '{{.ImportPath}}\t{{join .Imports " "}}', "./..."], dir, env, true).split("\n").filter(Boolean)) {
    const [ip, imports = ""] = l.split("\t");
    pkgs.set(ip, imports.split(" ").filter(Boolean));
  }
  const out = {};
  for (const cmd of [...pkgs.keys()].filter((p) => p.startsWith(`${self}/cmd/`)).sort()) {
    const seen = new Set();
    const mods = new Set();
    const stack = [cmd];
    while (stack.length) {
      const p = stack.pop();
      if (seen.has(p)) continue;
      seen.add(p);
      for (const i of pkgs.get(p) ?? []) {
        if (i.startsWith(`${self}/`) || i === self) stack.push(i);
        else if (/^[^/]+\.[^/]+\//.test(i) || /^[^/]+\.[^/]+$/.test(i)) mods.add(required.find((r) => i === r || i.startsWith(`${r}/`)) ?? i);
      }
    }
    out[cmd.slice(self.length + 1)] = [...mods].sort();
  }
  return out;
}

export function collectGo(root, policy) {
  const dir = join(root, "services/api");
  // Fixed target so the list does not depend on the developer's OS: the API ships as a linux binary.
  const env = { GOOS: "linux", GOARCH: "amd64", CGO_ENABLED: "0", GOFLAGS: "-mod=readonly" };
  const fmt = "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}";
  const lines = (pkg) => [...new Set(run("go", ["list", "-deps", "-f", fmt, pkg], dir, env).split("\n"))].sort();
  const problems = [];
  const all = [];
  // Every cmd/* main package is a binary built by services/api/Dockerfile.
  for (const cmd of readdirSync(join(dir, "cmd")).sort()) {
    if (statSync(join(dir, "cmd", cmd)).isDirectory()) all.push(...goEntries(lines(`./cmd/${cmd}`), "api", "server", cmd));
  }
  // Binaries installed into images with `go install module@version` (age in the API and walship images).
  // `go install` builds with the module's own go.mod, so list dependencies from the module's directory.
  for (const g of policy.goImages ?? []) {
    const resolved = run("go", ["list", "-m", "-f", "{{.Version}}", g.module], dir, env).trim();
    if (resolved !== g.version) {
      problems.push(`policy.goImages pins ${g.module}@${g.version} but services/api/go.mod resolves ${resolved}`);
      continue;
    }
    const modDir = run("go", ["list", "-m", "-f", "{{.Dir}}", g.module], dir, env).trim();
    run("go", ["mod", "download"], modDir, { GOFLAGS: "-mod=readonly" });
    const withMain = "{{with .Module}}{{.Path}}\t{{if .Main}}" + g.version + "{{else}}{{.Version}}{{end}}\t{{.Dir}}{{end}}";
    for (const pkg of g.packages) {
      const l = [...new Set(run("go", ["list", "-deps", "-f", withMain, `./${pkg}`], modDir, env).split("\n"))].sort();
      all.push(...goEntries(l, `image:${pkg.split("/").pop()}`, "server", pkg.split("/").pop()));
    }
  }
  const entries = mergeGo(all);
  const allBinaries = [...new Set(entries.flatMap((e) => e.binaries))].sort();
  // The Go standard library is linked into every binary and is BSD-3-Clause. Its licence text is committed
  // (licenses/go-standard-library.LICENSE) because distro Go packages do not ship it in GOROOT.
  entries.push({
    ecosystem: "go",
    area: "api",
    scope: "server",
    kind: "prod",
    source: "go",
    name: "go-standard-library",
    version: goVersionFromMod(readFileSync(join(dir, "go.mod"), "utf8")),
    license: "BSD-3-Clause",
    licenseSource: "declared",
    binaries: allBinaries,
    homepage: "https://go.dev",
    licenseTexts: [{ file: "LICENSE", text: readFileSync(join(root, "licenses/go-standard-library.LICENSE"), "utf8") }],
    notices: [],
  });
  const survey = goSurvey(root);
  const sums = goSumIntegrity(readFileSync(join(dir, "go.sum"), "utf8"));
  for (const e of entries) e.integrity = sums.get(`${e.name}@${e.version}`) ?? "";
  return { entries, problems: [...problems, ...survey.problems], goMods: survey.goMods, dockerfiles: survey.dockerfiles };
}

// ---------- grammars ----------

/** Names and licences from tm-grammars (the dataset behind shiki), or null when unreadable. */
export async function readGrammarMeta(dir) {
  for (const f of ["index.js", "index.mjs"]) {
    const p = join(dir, f);
    if (!existsSync(p)) continue;
    try {
      const mod = await import(pathToFileURL(p).href);
      const list = mod.grammars ?? mod.default?.grammars ?? mod.default;
      if (Array.isArray(list)) return list.map((g) => ({ name: g.name, license: g.license || "NOASSERTION" }));
    } catch {
      /* fall through */
    }
  }
  return null;
}

function walk(dir, out = []) {
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) {
      if (f !== "node_modules") walk(p, out);
    } else out.push(p);
  }
  return out;
}

/** Imports of grammar packages and grammar files in the client sources (cheap text scan). */
export function scanClientSources(root) {
  const src = join(root, "apps/client/src");
  const files = existsSync(src) ? walk(src) : [];
  const imports = new Set();
  for (const f of files.filter((x) => /\.(m?[jt]sx?)$/.test(x))) {
    for (const m of readFileSync(f, "utf8").matchAll(/['"]((?:shiki|@shikijs\/langs|tm-grammars)[^'"]*)['"]/g)) imports.add(m[1]);
  }
  const pub = join(root, "apps/client/public");
  const grammarFiles = [...files, ...(existsSync(pub) ? walk(pub) : [])]
    .filter((f) => /\.(tmLanguage|tmlanguage)(\.json)?$/.test(f))
    .map((f) => f.slice(root.length + 1));
  return { imports: [...imports].sort(), grammarFiles };
}

export async function collectGrammarInputs(root, npmEntriesList) {
  const clientEntries = npmEntriesList.filter((e) => e.scope === "client");
  const packages = [...new Set(clientEntries.map((e) => e.name))];
  const tm = clientEntries.find((e) => e.name === "tm-grammars");
  const meta = tm?.dir ? await readGrammarMeta(tm.dir) : null;
  return { packages, meta, ...scanClientSources(root) };
}

export async function collectAll(root = resolve("."), policy) {
  const npm = collectNpm(root, policy);
  const cargo = collectCargo(root, policy);
  const go = collectGo(root, policy);
  const grammarInputs = await collectGrammarInputs(root, npm.entries);
  const grammars = deriveGrammars(grammarInputs);
  return {
    grammarInputs,
    inventory: [...npm.entries, ...cargo.entries, ...go.entries],
    problems: [...npm.problems, ...cargo.problems, ...go.problems, ...grammars.errors],
    derivedGrammars: grammars.grammars,
    cargoManifests: cargo.cargoManifests,
    goMods: go.goMods,
    dockerfiles: go.dockerfiles,
  };
}
