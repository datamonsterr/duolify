// Collectors: turn each shipped ecosystem into inventory entries
// { ecosystem, area, scope, name, version, license, homepage?, copyright?, licenseTexts[], notices[] }.
// Only runtime (shipped) dependencies are listed. Sources are the lockfile-resolved packages on disk:
// pnpm store (pnpm install --frozen-lockfile), cargo registry (cargo fetch --locked), Go module cache (go mod download).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { detectLicense } from "./lib.mjs";

const LICENSE_FILE = /^(licen[cs]e|copying|unlicen[cs]e)([-._].*)?$/i;
const SOURCE_FILE = /\.(go|py|js|mjs|cjs|ts|rs|c|h|cc|cpp|java|json|yml|yaml|toml|sh)$/i;
const NOTICE_FILE = /^notice([-._].*)?$/i;

const run = (cmd, args, cwd, env = {}) =>
  execFileSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "inherit"] });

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

// ---------- npm (pnpm) ----------

function isPlatformPackage(dir) {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    return Boolean(pkg.os?.length || pkg.cpu?.length);
  } catch {
    return false;
  }
}

/** Pure: pnpm `licenses list --json --long` output to entries. `readDir` is injectable for tests. */
export function npmEntries(json, area, scope, readDir = readTexts) {
  const out = [];
  for (const [license, pkgs] of Object.entries(json)) {
    for (const p of pkgs) {
      p.versions.forEach((version, i) => {
        // Platform binaries (esbuild, rolldown, ...) are only installed on a matching host; listing them would
        // make the notices page depend on the machine that generated it. They declare "os"/"cpu".
        if (isPlatformPackage(p.paths[i] ?? p.paths[0])) return;
        out.push({
          ecosystem: "npm",
          area,
          scope,
          name: p.name,
          version,
          license,
          homepage: p.homepage,
          author: p.author,
          ...readDir(p.paths[i] ?? p.paths[0]),
        });
      });
    }
  }
  return out;
}

export function collectNpm(root) {
  const areas = [
    { area: "client", dir: "apps/client", scope: "client" },
    { area: "edge", dir: "edge", scope: "server" },
  ];
  return areas.flatMap(({ area, dir, scope }) => {
    const json = JSON.parse(run("pnpm", ["licenses", "list", "--prod", "--json", "--long"], join(root, dir)));
    return npmEntries(json, area, scope);
  });
}

// ---------- cargo ----------

const isProcMacro = (p) => (p?.targets ?? []).some((t) => (t.kind ?? []).includes("proc-macro"));

/** Pure: cargo metadata JSON to entries, following normal (runtime) dependency edges from workspace members. */
export function cargoEntries(meta, area, scope, readDir = readTexts) {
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
    .map((p) => {
      const texts = readDir(dirname(p.manifest_path));
      let license = p.license;
      if (!license) {
        const detected = texts.licenseTexts.map((t) => detectLicense(t.text));
        license = detected.length ? [...new Set(detected)].join(" AND ") : "NOASSERTION";
      }
      return {
        ecosystem: "cargo",
        area,
        scope,
        name: p.name,
        version: p.version,
        license,
        homepage: p.homepage ?? p.repository ?? undefined,
        author: (p.authors ?? []).join(", ") || undefined,
        ...texts,
      };
    });
}

export function collectCargo(root) {
  const projects = [
    { area: "engine", manifest: "engine/Cargo.toml", scope: "server" },
    { area: "tauri", manifest: "apps/client/src-tauri/Cargo.toml", scope: "client" },
  ];
  return projects.flatMap(({ area, manifest, scope }) => {
    const meta = JSON.parse(run("cargo", ["metadata", "--locked", "--format-version", "1", "--manifest-path", join(root, manifest)], root));
    return cargoEntries(meta, area, scope);
  });
}

// ---------- go ----------

/** Pure: lines "path<TAB>version<TAB>dir" to entries. Licence is detected from the module's licence files. */
export function goEntries(lines, area, scope, readDir = readTexts) {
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
        name,
        version,
        license: detected.length ? detected.join(" AND ") : "NOASSERTION",
        ...texts,
      };
    });
}

export function collectGo(root) {
  const dir = join(root, "services/api");
  // Fixed target so the list does not depend on the developer's OS: the API ships as a linux binary.
  const env = { GOOS: "linux", GOARCH: "amd64", CGO_ENABLED: "0", GOFLAGS: "-mod=readonly" };
  const out = run(
    "go",
    ["list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}}\t{{.Version}}\t{{.Dir}}{{end}}{{end}}", "./cmd/..."],
    dir,
    env,
  );
  const lines = [...new Set(out.split("\n"))].sort();
  const entries = goEntries(lines, "api", "server");
  // The Go standard library is linked into every binary and is BSD-3-Clause. Its licence text is committed
  // (licenses/go-standard-library.LICENSE) because distro Go packages do not ship it in GOROOT.
  const version = run("go", ["env", "GOVERSION"], dir).trim().replace(/^go/, "");
  entries.push({
    ecosystem: "go",
    area: "api",
    scope: "server",
    name: "go-standard-library",
    version,
    license: "BSD-3-Clause",
    homepage: "https://go.dev",
    licenseTexts: [{ file: "LICENSE", text: readFileSync(join(root, "licenses/go-standard-library.LICENSE"), "utf8") }],
    notices: [],
  });
  return entries;
}

export function collectAll(root = resolve(".")) {
  return [...collectNpm(root), ...collectCargo(root), ...collectGo(root)];
}
