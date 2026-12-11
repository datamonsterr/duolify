# Duolify — agent guide

Duolify turns any topic a person wants to learn long-term into a Duolingo-style app: courses, short lessons, streaks, friend streaks and credits. Lessons are **Motion HTML** slides played in the app, never rendered to video.

## Layout

| Path | What | Stack |
|---|---|---|
| `apps/client` | Desktop + mobile app | Tauri 2, React, TypeScript, Vite |
| `services/api` | Public API router, auth, progress, streaks, credits, workers | Go |
| `engine` | AI agent engine: course and lesson generation, chat, notes, evals | Rust (Cargo workspace, gRPC via tonic) |
| `edge` | Cloudflare Workers for public reads and edge transport | TypeScript, Wrangler, Workers Vitest |
| `proto` | gRPC contract between `services/api` and `engine` | Protobuf + buf |
| `evals` | Golden-set config (dataset lives on Hugging Face) | — |
| `infra` | Docker, Railway config, backups | Docker compose, Railway |
| `openspec` | Specs and change proposals | OpenSpec |
| `.mise/tasks` | One task file per area | mise |

## Rules

Gated rules run in the `repo-lint` CI job and in lefthook; `mise run repo:lint` runs them all.

| Rule | Gate |
|---|---|
| Run tools and tasks through `mise` (`mise tasks` lists them); no ad-hoc scripts | `mise run repo:scripts-referenced` |
| Every area exposes `<area>:lint`, `<area>:test`, `<area>:build` | `mise run repo:area-contract` |
| No secrets or tracked `.env` files | `mise run repo:secrets` |
| Every env var the code reads is in `.env.example`, with a comment | `mise run repo:env-example` |
| A `proto` change comes with matching changes in `services/api` and `engine` | `mise run repo:proto-pairing` |
| Conventional Commits for commit subjects and PR titles | `mise run repo:pr-title`, commit-msg hook |
| Relative links in Markdown resolve | `mise run repo:md-links` |
| AI features have golden-set cases and pass evals (`evals/README.md`) | `mise run engine:eval` |

Not gated:

- Check current docs (Context7 or official site) before coding against any library, framework, SDK or CLI.
- TDD order for features: e2e test, then integration test, then unit test, then code until all pass.
- Feature work starts with an OpenSpec change (`openspec/changes/<id>`). Every spec covers data backup, analytics events (PostHog) and, when AI is involved, model testing and reliability (evals, fallbacks).
- Keep services stateless. State lives in Postgres, Redis and object storage.
- Wrap local QA commands in `mise run qa:run -- <command>` (e.g. `mise run qa:run -- mise run client:e2e`); keep QA clones, caches, browsers and pnpm stores out of `/tmp`.

## Tracking and docs

- **Issues**: GitHub Issues on `datamonsterr/duolify`. Flow: OpenSpec change (`openspec validate <id> --strict`), an `epic` issue, `/to-tickets` into sub-issues with native blocked-by edges, then one PR per ticket with `Closes #<n>`. Each ticket states spec path, tests in TDD order, acceptance tasks, analytics, data/backup and AI reliability. External PRs are not a triage surface.
- **Labels**: triage roles `needs-triage`, `needs-info`, `ready-for-agent` (no human needed), `ready-for-human`, `wontfix`; plus `epic` and `area:{api,engine,client,infra,ci,specs,design}`.
- **Domain**: single-context. `CONTEXT.md` is the glossary (skills calling it `GLOSSARY.md` mean this file): use its terms, and add missing ones in the same PR. Read the `docs/adr/` records for the area you change; if you contradict one, say so and propose a new ADR. Current requirements are in `openspec/specs/`.
- **Skills**: OtherSkill routes them (`otherskill.config.json`, `.otherskill/bank`); see `docs/agents/skills.md`. To learn from an existing app, use `reverse-to-spec` (packaged targets need the `rea@rea` plugin).
- **CI**: tiers, secrets and failure reading are in `docs/ci.md`.

## Workflow

Branch from `main`. A task is done when its PR is merged into `main`; then remove its worktree (`git worktree remove <path>`, never `--force`).

## CI/CD Resource & Push Policy
This account shares 40 concurrent GitHub Actions slots across all repos and a 3,000 min/month private-repo budget. Treat CI as a final verification gate, NOT a scratchpad.

1. **Verify locally before pushing:** Run the repo's local check task (`mise run check`, `cargo clippy`, `pnpm lint && pnpm typecheck && pnpm test`) and confirm it passes before `git push`.
2. **Batch commits:** Do not push after every small edit. Commit locally and push only when a logical milestone passes local checks.
3. **Draft PRs first:** Always open new PRs as `--draft` (`gh pr create --draft`). Only mark ready (`gh pr ready`) once local checks pass and implementation is complete.
4. **No unnecessary heavy triggers:** Do not add `e2e` or `bench` labels unless explicitly requested.
5. **Workflow hygiene** (enforced by `mise run repo:workflows`): Every new GitHub Actions workflow MUST include `concurrency` (`cancel-in-progress: true`), `timeout-minutes` on every job, and path filters. Never add `macos-*` or `windows-*` jobs to private PR triggers.
