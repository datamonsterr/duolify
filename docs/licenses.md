# Licences and open-source notices

Every package that ships in Duolify must be under a licence on the allowlist, and every shipped package appears on the open-source notices page. The contract is `openspec/changes/course-studio/design.md` section 6.

## Tasks

| Task | What |
|---|---|
| `mise run licenses:fetch` | Make lockfile packages available offline (pnpm store, cargo registry, Go module cache). Never edits a lockfile. |
| `mise run licenses:check` | Fail on any shipped dependency or grammar outside the policy. CI runs this. |
| `mise run licenses:notices` | Regenerate `apps/client/public/open-source-notices.html`. Run it after a lockfile change and commit the result. |
| `mise run licenses:notices-check` | Fail when the committed page is stale. CI runs this. |
| `mise run licenses:test` | Tests with GPL and clean fixture package sets (`scripts/licenses/fixtures/`). |

## What is checked

Only runtime (shipped) dependencies, resolved from the lockfiles:

- **npm**: `pnpm licenses list --prod` for `apps/client` (client) and `edge` (server). Platform-specific native packages (those declaring `os` or `cpu`, such as esbuild binaries) are skipped so the page does not depend on the generating host.
- **Rust**: `cargo metadata --locked` for `engine` (server) and `apps/client/src-tauri` (client). Normal dependency edges only; build, dev and proc-macro crates are not shipped.
- **Go**: `go list -deps ./cmd/...` in `services/api` for a fixed `linux/amd64` target (server). Go modules carry no SPDX metadata, so the licence is detected from the module's `LICENSE` files (`detectLicense` in `scripts/licenses/lib.mjs`); an unrecognised text is `NOASSERTION` and fails. The Go standard library is listed from the committed `licenses/go-standard-library.LICENSE`.

Not covered: base images, system packages, fonts and assets that are not packages. Review those when added.

## Policy (`licenses/policy.json`)

- `allow`: MIT, ISC, BSD-2/3-Clause, Apache-2.0, 0BSD, Unlicense, Zlib, CC0-1.0, Unicode, BlueOak and Python-2.0, plus the permissive ones the current tree needs (MIT-0, BSL-1.0, CDLA-Permissive-2.0, CC-BY-4.0, Apache-2.0 WITH LLVM-exception). Order is the preference order when an expression offers a choice.
- `serverOnly`: MPL-2.0 and EPL-2.0. Allowed in `engine`, `edge` and `services/api`; a failure in the client bundle or the Tauri app.
- `X OR Y` passes when any alternative is allowed, and the chosen one is recorded (DOMPurify `MPL-2.0 OR Apache-2.0` is used under Apache-2.0, and shown that way on the notices page). `X AND Y` needs every term allowed. Legacy `A/B` means `A OR B`.
- GPL, AGPL and LGPL only licences fail. Unknown, `NOASSERTION` or unrecognised licences fail.
- Any package can have a reviewed override:

  ```json
  { "ecosystem": "npm", "name": "pkg", "version": "1.2.3", "license": "MIT",
    "reason": "no licence field; LICENSE file in the tarball is MIT", "reviewed": "2026-12-08" }
  ```

  `reason` and `reviewed` are required; `version` is optional but keep it, so a new version is re-reviewed. An override that matches no package prints a warning: remove it.

## Grammars (`licenses/grammars.json`)

Code highlighters bundle grammars with their own licences. List every bundled grammar with its licence; only MIT, BSD-2-Clause, BSD-3-Clause and Apache-2.0 pass. GPL-3.0 grammars (ada, gnuplot, nginx, org, racket), MPL-2.0 and `NOASSERTION` fail. No highlighter ships today, so the list is empty.

## Adding a dependency

1. Add it, update the lockfile, run `mise run licenses:fetch && mise run licenses:check`.
2. If it fails, pick an alternative. Do not widen `allow` without a decision recorded in an ADR or the OpenSpec change.
3. Run `mise run licenses:notices` and commit the regenerated page with the lockfile.

## Notices page

`apps/client/public/open-source-notices.html` (served at `/open-source-notices.html`) lists every shipped package with version, licence, copyright and the full licence text, plus Apache NOTICE files. It is sorted, has no timestamps or host paths, and is byte-identical for the same lockfiles on Linux. Packages whose tarball has no licence file are marked with a link to the standard SPDX terms. Generate it on Linux (CI does); other hosts may install different optional packages.
