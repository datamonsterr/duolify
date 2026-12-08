# Licences and open-source notices

Every package that ships in Duolify must be under a licence on the allowlist, and every shipped package appears on the open-source notices page. The contract is `openspec/changes/course-studio/design.md` section 6.

## Tasks

| Task | What |
|---|---|
| `mise run licenses:fetch` | Make lockfile packages available offline: every pnpm os/cpu variant, cargo registry, Go module cache (also for `go install`ed modules). Never edits a lockfile. To relink an existing node_modules, run `node scripts/licenses/cli.mjs fetch --force` to relink an existing node_modules. |
| `mise run licenses:check` | Fail on any shipped dependency or grammar outside the policy. CI runs this. |
| `mise run licenses:notices` | Regenerate `apps/client/public/open-source-notices.html`. Run it after a lockfile change and commit the result. |
| `mise run licenses:notices-check` | Fail when the committed page is stale. CI runs this. |
| `mise run licenses:test` | Tests with GPL and clean fixture package sets (`scripts/licenses/fixtures/`). |

## What is checked

Everything is derived from the lockfiles, not from what happens to be installed, so the result does not depend on the host:

- **npm**: the `pnpm-lock.yaml` dependency graph, per importer. Every importer needs a scope in `policy.importers` (`client` or `server`); an unknown importer fails. Production dependencies are checked and listed. For client importers, devDependencies are checked too (a dev dependency can end up bundled) but not listed, except packages copied into `public/` (`policy.publicAssets`, today `msw` for `mockServiceWorker.js`). Build tooling in client devDependencies may carry MPL/EPL (`devToolingAllowServerOnly`); GPL-family still fails. Every os/cpu platform variant is checked: `licenses:fetch` installs them all (`--os/--cpu/--libc` from the lockfile). The licence is the package's own `license` field. A package without one is `NOASSERTION` and needs an override; pnpm's inference from a LICENSE file is not evidence.
- **Rust**: every Cargo root. `policy.cargoRoots` assigns a scope to each (`engine` server, `apps/client/src-tauri` client); a tracked `Cargo.toml` outside them fails. `cargo metadata --locked --all-features`, normal edges only (build, dev and proc-macro crates are not shipped).
- **Go**: `go list -deps` for every `cmd/*` binary of `services/api` (linux/amd64), plus the binaries installed into images with `go install` (declared in `policy.goImages`, listed from the module's own `go.mod`; a Dockerfile `go install` that is not declared fails, and so does a pin that differs from `go.mod`). Each module records which binaries link it. Go has no SPDX metadata, so the licence is detected from the `LICENSE` text (`detectLicense`): the title of long licences and the grant sentence of short ones. A text that matches no licence or several (a GPL text carrying an MIT grant) is `NOASSERTION` and needs an override. The notices page shows the Go version from the `go` directive of `services/api/go.mod`; the standard library licence is committed as `licenses/go-standard-library.LICENSE`.
- **Grammars**: derived from what is bundled. If `shiki`, `tm-grammars` or `@shikijs/langs` is a client dependency, every grammar it bundles is judged by its licence from `tm-grammars` (all of them for a bare `shiki` import or no import; only the named ones for `shiki/langs/<name>` imports). `.tmLanguage` files in the client must be declared in `licenses/grammars.json`. See below.

Not covered: base images, system packages, fonts and assets that are not packages.

## Policy (`licenses/policy.json`)

- `allow`: MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, Unlicense, Zlib, CC0-1.0, Unicode, BlueOak and Python-2.0, plus the permissive ones the tree needs (MIT-0, BSL-1.0, CDLA-Permissive-2.0, CC-BY-4.0, Apache-2.0 WITH LLVM-exception). Order is the preference order when an expression offers a choice. `withExceptions` lists the allowed `WITH` exceptions.
- `serverOnly`: MPL-2.0 and EPL-2.0. Allowed in `engine`, `edge` and `services/api`; a failure in the client bundle or the Tauri app unless listed in `clientExceptions`.
- Expressions are validated: `MIT OR )`, `MIT OR AND` or an unknown `WITH` exception fail. `X OR Y` passes when any alternative is allowed and the chosen one is recorded (DOMPurify `MPL-2.0 OR Apache-2.0` is used under Apache-2.0). `X AND Y` needs every term allowed. Legacy `A/B` means `A OR B`.
- GPL, AGPL and LGPL only licences fail. Unknown, `NOASSERTION` or unrecognised licences fail.
- `overrides` (reviewed, bound to ecosystem, name and exact version, with `reason` and `reviewed`):

  ```json
  { "ecosystem": "npm", "name": "pkg", "version": "1.2.3", "license": "MIT",
    "reason": "no licence field; LICENSE file in the tarball is MIT", "reviewed": "2026-12-08" }
  ```

  An override can never clear a declared GPL-family-only licence. An override with `binaries` is limited to those Go binaries, and with `internalOnly` it accepts a copyleft licence for them (madmin-go, `cmd/backup-init`); the check fails if the module reaches any other binary, and internal-only packages are not listed on the notices page.
- `clientExceptions`: version-bound permission for a server-only licence in the client (the four Tauri MPL crates).
- **MPL integrity**: for any MPL-2.0 package the check fails on `[patch]`/`[replace]` entries naming it in any Cargo manifest, on a path or git source, on a tracked `Cargo.toml` that is a copy of it, and on `replace` directives or a tracked `vendor/` for MPL Go modules. The notices page links MPL and EPL packages to their exact source.

## Grammars (`licenses/grammars.json`)

Only MIT, BSD-2-Clause, BSD-3-Clause and Apache-2.0 grammars pass. GPL-3.0 grammars (ada, gnuplot, nginx, org, racket), MPL-2.0 and `NOASSERTION` fail. The list in this file only declares extras (vendored grammar files); the bundled Shiki grammars are derived automatically and checked even when the list is empty. Derived grammars also appear on the notices page.

## Adding a dependency

1. Add it, update the lockfile, run `mise run licenses:fetch && mise run licenses:check`.
2. If it fails, pick an alternative. Do not widen `allow` without a decision recorded in an ADR or the OpenSpec change.
3. Run `mise run licenses:notices` and commit the regenerated page with the lockfile. A package that ships no licence file needs the standard text under `licenses/texts/<SPDX id>.txt`; generation fails without it.

## Notices page

`apps/client/public/open-source-notices.html` (served at `/open-source-notices.html`) lists every shipped package with version, licence, copyright and the full licence text, plus Apache NOTICE files. It is sorted, has no timestamps or host paths, and is byte-identical for the same lockfiles on Linux. Packages whose tarball has no licence file are marked with a link to the standard SPDX terms. It is derived from the lockfiles, so it is the same on every host. Packages without a licence file use the vendored SPDX text from `licenses/texts/` plus the author from package metadata. Notices stay prod-only (plus `public/` assets); internal ops tools and dev tooling are not listed.
