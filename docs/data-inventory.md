# Data inventory

Course Studio scene documents (`.duo`) belong to the Course version in Postgres.
That version links to a compiled Slide bundle in application object storage.
The storage integration must include both in the nightly Course backup and
Learner export. Course deletion and account erasure remove the document and
its bundle with the Course, retaining any shared object while another retained
version references it. Restore must recover the bundle or reproduce its bytes
with the pinned registry and compiler. Presets are versioned repository content.
Course Studio M1a provides the compiler and local bundle format. Database,
object-storage publication, backup, export and erasure wiring are pending.

E7-11: `credit_payment_attempts` references immutable inbox event ids and stores
bounded attempts, cumulative attempts/replay counters, retry/terminal timestamps
and a closed reason code. It contains no provider error or raw payload. Account
export includes it through the inbox's order/session/subscription bindings;
deletion retains it via pseudonymized financial orders for at least seven years.
Deletion/truncation is blocked. It enters encrypted nightly dumps and the existing
35-day `financial/` snapshot class. The backup fixture creates, restores and
replays its rows; the anonymizer explicitly classifies its text columns.

The independent daily River `financial_diagnostic_retention` job purges raw
redacted envelopes after 30 days and clears derived `credit_outbox`
properties after 90 days (including undelivered events). Event keys, identity pseudonyms, ledger, immutable
catalogue versions, financial audit/provenance and annual schedules remain for
seven years; no live financial history is deleted by snapshot rotation. The daily
`financial_reconciliation` job compares independent canonical TEST inventory with
business outcomes and catches up funded grants. The restore drill checks wallets,
paid liability including held allocations, reserve at each historical catalogue's
protected cost ceiling, annual schedule keys/dates, refunds/debt, outbox and
tombstones, then fingerprints retained financial rows across a second replay.
Quarterly scheduled replay requires owner-supplied HMAC-signed TEST fixtures and
uses only the existing isolated restore/local RustFS workflow (ADR 0012).
`payment_reconciliation_failed` uses the reserved operations UUID and closed
channel/reason properties through the existing PostHog wrapper; opt-out suppresses
delivery without disabling operational alerts. No AI behavior or model data is added.

E11-06: Infrastructure environments (dev, staging, prod; Hetzner VMs with Cloudflare R2 per ADR 0015, originally Railway) and release gates. No new database tables, schemas, or learner data are added. Infrastructure configuration is Git-backed across dev, staging, and prod Railway environments with stateless services and Postgres/Redis/S3 roles; secrets are preserved rather than committed to Git, and secret values are strictly redacted in plan summaries and error output. PreDeploy migrations (/api migrate) and readiness probes (/readyz) enforce rollback on unhealthy states. Live apply operations stay disabled and gated on E11-07 (#54). Telemetry uses operational deploy/health logs only, with the reserved operations UUID (00000000-0000-4000-8000-000000000011) and opt-out suppression; no learner text or secret values are captured.

E15-02: `courses` gains `visibility` (`private` default | `link`; `public` is reserved for the marketplace). New table `publication_links` (course id, SHA-256 `token_hash`, `created_at`, `revoked_at`, nullable `revoked_by_action_id` FK to `moderation_actions(id)` for takedown link restoration; at most one active row per course) is in the nightly encrypted dump, the account export (ids and dates only) and is erased with the Course, so no hash outlives its owner's account. The link token is 160 random bits from `crypto/rand`; the plaintext appears only in the one HTTP response that creates or rotates the link, never in storage, logs, backup logs or analytics, and revoke or rotate takes effect on the next request (no cache). New table `publication_preview_limits` holds per-IP counters for the anonymous preview: a SHA-256 of the address, a count and an expiry (default 60 requests per 60 seconds, `SHARING_PREVIEW_RATE_LIMIT_PER_IP` and `SHARING_PREVIEW_RATE_WINDOW_SECONDS`); rows expire with the window, are purged opportunistically, hold no learner id and are excluded from restore checks. Public preview payload allowlist: title, description, version, creator username, display name and avatar, outline, up to three sample slides, aggregate enrollment count and ready lesson counts; never answers, explanations, retry pool or narration audio, and always `X-Robots-Tag: noindex` plus `<meta name="robots">`. PostHog: `course_visibility_changed`, `course_published`, `share_link_created`, `share_link_revoked`, `share_link_opened` carry course UUID, version, lesson count and enums only; an anonymous open is attributed to the operations identity and never carries a token, URL or IP. Defaults pending E15-12: public domain (`SHARING_PUBLIC_DOMAIN`), app scheme (`SHARING_APP_SCHEME`), publisher age 18 (`SHARING_MIN_PUBLISHER_AGE`).

E8-05: new tables `quick_note_chat_sources` (note id, learner id, thread id, message id, optional lesson id, `unavailable` flag; ids only, no text) and `tutor_thread_deletion_tombstones` (thread uuid and deletion time only; no learner id and no text; pruned after 35 days, the encrypted snapshot rotation). A reply saved as a note is copied once into `quick_notes.raw_text` (clipped to 2,000 bytes) with action key `tutor-message:<message id>`. Deleting a thread, in one transaction, removes its messages, nulls message references on `tutor_turns`, clears the ids on surviving provenance and sets `unavailable`, and writes the tombstone; the notes stay readable and exportable with "source unavailable". Dumps carry notes, provenance and tombstones but no deleted thread text; `ApplyDeletionTombstones` re-applies thread tombstones after a restore (fixture and restore check cover it). Export includes `quick_note_chat_sources`; account erasure cascades both learner-linked tables. Analytics: `quick_note_created` (entry_point=chat, length) from the notes service and client `ui_control_activated` (`surface=tutor_chat`, `control_id=delete_thread`), no text, honouring opt-out. No secrets; no new AI call.

E8-04: no table or column changes. The lesson tutor sheet sends only a lesson id and slide index; the API verifies the lesson against the Learner's own `course_lesson_stubs` and `course_units` rows and builds `current_lesson` (title, goal) itself, so nothing new is persisted and the E8 thread tables stay authoritative (existing backup, restore, export and deletion checks apply unchanged). Unsent tutor drafts live only in `sessionStorage` under `tutor-draft:<learner>:<course>`: ephemeral, never backed up or synced, and removed by `session.clear()` on logout. PostHog: `tutor_message_sent` gains boolean `has_lesson_context`, `ui_sheet_opened` accepts `sheet_id=lesson_tutor`, `ui_recovery_selected` accepts `surface=lesson_tutor` with `action` in `retry`, `reload`, `top_up`, `read_transcript`; no message, draft or lesson text is sent.

E9-04: `quick_notes` adds optimistic revision concurrency column `version` (integer default 1) and `reviewed_at` (timestamptz). Included in nightly encrypted database dumps; restore fixture seeds a versioned note and verifies complete row preservation. Account export includes owned quick notes with version and reviewed timestamp; account deletion cascade-erases them within 30 days. Restored deletion tombstones remove learner notes before serving. Analytics catalogue defines `quick_note_reviewed` and `quick_note_deleted` (carrying `note_id` only) and `ui_control_activated` (`control_id=export_notes`); note text, search queries, and filter terms are strictly excluded from PostHog.

E9-03: `quick_notes` adds `raw_version` (integer default 1) and partial index `quick_notes_pending_enrichment` on `(learner_id, created_at ASC) WHERE status = 'enrichment_pending'`. Tracks note edits to reject stale background enrichment jobs. Enrichment recovery also stores a fencing UUID (`enrichment_claim_id`) and lease deadline (`enrichment_lease_until`), with a learner-scoped partial index for active leases. Preserved in nightly encrypted database dumps; the restore fixture includes a claimed note and compares complete rows. These operational fields are erased with account deletion within 30 days; they contain no learner text and do not appear in analytics.

E9-02: `quick_note_enrichments` stores AI-generated summaries, tags, and course lesson links for quick notes with version, model, and provider provenance metadata. Foreign or hallucinated lesson links are filtered out before persistence. Included in nightly encrypted database dumps; restore fixture seeds an enrichment and verifies complete row preservation. Account export includes owned quick note enrichments; account deletion cascade-erases them within 30 days. Restored deletion tombstones remove learner note enrichments before serving. Analytics catalogue defines `quick_note_enriched` and `quick_note_enrichment_failed` (carrying `note_id`, `reason`, `error_code`); raw note text and AI summaries are strictly excluded from PostHog.

E9-05: `bookmarks` stores unique learner-target pointers (lesson or exact stable slide index) with stable action keys, course and lesson titles. Included in nightly encrypted database dumps; restore fixture seeds a bookmark and verifies complete row preservation. Account export includes owned bookmarks; account deletion cascade-erases them within 30 days. Restored deletion tombstones remove bookmarks before serving. Removed or deleted targets are flagged unavailable and remain removable. Device offline queue is ephemeral local state and disposable after server acknowledgement. Analytics catalogue defines `bookmark_added`, `bookmark_removed`, and `bookmark_opened` (carrying `target_type`, `course_id`, `lesson_id`, `slide_id`); private text, notes, and slide HTML are strictly excluded from PostHog. No AI behavior or secrets in this ticket.

E9-01: `quick_notes` stores raw learner quick notes with stable action key, authorized course/lesson/slide references, raw text (up to 2,000 characters), status `enrichment_pending` and review state. Included in nightly encrypted database dumps; restore fixture seeds a note and verifies complete row preservation. Account export includes owned quick notes; account deletion cascade-erases them within 30 days. Restored deletion tombstones remove learner notes before serving. Device-saved drafts and offline queues are ephemeral local state and are not backed up. Analytics catalogue defines `quick_note_created` (entry_point=slide|lesson|chat and character length only) and `ui_sheet_opened` (sheet_id=quick_note); note text is strictly excluded from PostHog. No AI behavior or secrets in this ticket.

E3-02 adds `lesson_playback_positions`: one learner/lesson cursor containing the
immutable manifest version, opaque slide ID, bounded time in milliseconds and
UTC `updated_at`. This is navigation state and cannot award XP or completion.
It joins encrypted nightly Postgres dumps retained for 14 days. Backup fixtures
compare the entire restored row and verify deletion tombstones erase it. Learner
exports include the row; account/lesson deletion cascades immediate erasure.
Device `sessionStorage` keys `player:position:<learner UUID>:<lesson UUID>` are
disposable recovery cursors, cleared on logout. Save failures visibly offer Retry;
durable offline reconciliation and lesson caching remain E3-04/E3-03. Analytics
records only registered IDs, numeric watch time/index, offline and fixed codes.

E3-04 adds `lesson_playback_sync_events`: non-authoritative playback progress events
with stable action key, learner UUID, lesson UUID, manifest version, slide ID, bounded
time in milliseconds, UTC `occurred_at`, and `created_at`. It joins encrypted nightly
Postgres dumps retained for 14 days. Backup fixtures compare the entire restored row
and verify deletion tombstones erase it. Learner exports include the row; account and
lesson deletion cascade immediate erasure. Device `localStorage` keys
`player:sync-queue:<learner UUID>:<lesson UUID>` retain pending offline progress events
until server acknowledgment and clear on logout. Reconciled events update canonical
cursors monotonically without granting completion or XP.

E3-05 adds `explanation` per slide in object lesson manifests stored in application object
storage. Explanations provide accessible static recovery and captions under reduced
motion or asset failure without learner data, private questions, or assessment leaks.
It contains bounded course content (<= 20,000 characters per slide), backed up with
object versioning alongside Motion HTML slides and manifests. No new Postgres tables
or personal learner data are collected; PostHog analytics records only registered
error codes and recovery actions (`lesson_player_error`, `ui_recovery_selected`)
without slide or learner text.

Slide regions (change `immersive-mobile-lesson-player`) add an optional `regions` list
per slide in generated object lesson manifests: region id, normalized stage box, optional
Slide-clock window, closed role and a plain-text description (<= 6 per slide, <= 300
characters each). They are derived Lesson content generated by the Engine, never learner
data, and are validated again at publication. They live only in the manifest object, so
they are backed up and restored with object versioning like slides and manifests (the
restore drill fixture includes a manifest with regions); no Postgres column, export or
erasure path changes. The playback manifest sent to clients does not include them.

Immersive Lesson player (change `immersive-mobile-lesson-player`) adds three Postgres stores and one
non-store, all in nightly encrypted general dumps (14-day retention), the account export and the
account erasure cascade; the restore drill fixture holds a row of each and compares complete rows.

| Data | Where | Content | Backup, export, erasure |
|---|---|---|---|
| Playback settings | `learner_profiles.fullscreen_on_rotate`, `autoplay`, `auto_send_after_dictation` (migration `20261124220000`) | Three booleans, default true. No history. | Dump with the profile; exported with the profile; erased with it. All are booleans, so the backup anonymizer needs no rule. The fixture sets all three to false so a restore that fell back to defaults fails. |
| Guide (mascot) preference | `learner_profiles.mascot` jsonb (migration `20261125020000`): `mode`, optional palette (allowlisted hex slots), up to 2 accessories, optional `character_id`, `companion_visible` | Closed object, at most 2 KiB, no free text. Built-in Buo when the chosen Character is deleted. | Dump with the profile; exported with the profile; erased with it. The backup anonymizer keeps it (no personal data). The fixture sets a non-default value so a restore that fell back to defaults fails. |
| Region-question anchor | `tutor_messages.anchor_*` (migration `20261124270000`) | Where a Lesson tutor question was asked: Lesson id, Slide index and id, playback time, stage-normalised rectangle, ids of the declared regions used, grounding (`regions` or `whole_slide`). Every column is null for ordinary questions. Ids and numbers only; no Slide text, no region description. | Dump with the message; exported and erased with the thread. `anchor_lesson_id` is `ON DELETE SET NULL`, so a removed Lesson keeps the message. The fixture holds an anchored message. |
| Quick note anchor | `quick_note_anchors` (migration `20261124340000`) | Playback time, optional normalised rectangle, `input_kind` (`typed` or `voice`) for a note taken in the player. The Slide is the note's own `slide_id`. | Cascades from the note; listed in export and erasure; dump with the note. The fixture's full-row comparison covers the table. |
| Guided chat draft | `guided_chat_drafts` (migration `20261125000000`) | Per Learner and script: `script_version`, current `step_id` and bounded `answers` JSON (at most 16 KB, 32 answers) for resuming a scripted chat. Secrets, codes and passwords are never saved by the client. `PUT` uses `If-Match` on the `updated_at` ETag. | Rows expire 30 days after the last save and the retention worker purges them. In the nightly dump (14 days), in the account export, erased by cascade; the restore drill compares the table, purges expired rows and checks erased accounts stay gone. Never sent to analytics. |
| Voice recordings | none | Audio is sent to the transcription route and discarded. It is not written to Postgres, object storage, logs or queues; there is nothing to back up, export or erase. Only the transcript text is returned to the client; it is stored only if the Learner sends it or saves it as a note, as ordinary text. Provider data collection is denied (ADR 0021). | Daily-cap and burst counters are Redis keys with an expiry (not backed up, expendable). Transcription usage settles as an ordinary usage row (counts and cost, no text). |

Operational limits for voice (1 MB, 30 seconds, 6 per minute, daily cap from the pricing version's
quote policy) live in code and the approved pricing config, not in environment variables, so a
restore has no feature switch to re-apply. The Caddy body limit for the route is in
`infra/deploy/Caddyfile`.

E3-06 adds device-disposable course library download index:
On the client, `localStorage` key `duolify:download-index:<learner ID>` retains the
device-disposable index of downloaded course IDs, completion timestamps, and lesson IDs
to enable offline course library playback and storage accounting. This index is disposable,
cleared on explicit logout or session expiry via `clearDownloadIndex()`, and never backed up to
servers. Server-side entitlement is derived dynamically from existing subscription terms
(`credit_subscription_terms`, `credit_subscriptions`, and `credit_subscription_revocations`),
requiring no new Postgres tables or personal learner data. Unentitled learners or expired
subscriptions cannot trigger new bulk downloads, but existing downloaded and opened lesson
artifacts remain playable offline. Analytics allowlist registers `ui_control_activated` with
`control_id: "download_library"` and `ui_recovery_selected` with error codes
`"subscription_required"` and `"download_failed"`, strictly excluding learner or slide text.

E2-01: personalized preview output (sample outline and Motion HTML) stays in component
memory and is discarded on Back/leave; no Course, enrollment, object or new learner
table is created. The existing immutable `pricing_quotes.snapshot.input.brief_revision`
contains only an opaque confirmed revision ID, never brief/profile text. Existing
quote/job/usage/ledger export and pseudonymization policies in `accounts/privacy.go`
apply; financial records retain seven years and encrypted snapshots rotate after
35 days. Confirmed briefs retain E2-06 expiry/erasure. Restore fixtures preserve
revision-bound preview quotes alongside reservations and replay account erasures.


E7-04: `credit_checkout_orders` stores immutable illustrative pending order IDs,
request dedupe keys, pseudonymous owner references, optional quote IDs and original
catalogue SKU, amount, currency, Credits, billing period and fixed internal return
destination. It contains no draft text, raw notes, card data or provider secrets.
Included in encrypted nightly financial dumps (35-day snapshot retention, PITR where
available), with at least seven-year live retention. Backup fixtures seed non-empty
orders and compare complete restored rows. Account export includes owned orders;
deletion and restore tombstones null learner IDs while retaining pseudonymous
financial provenance. These illustrative orders never fulfill or grant Credits.
Client recovery stores only account-scoped order/quote IDs in session storage;
logout/deletion clears them. Mounted work remains local to its owning feature,
and no local state or callback can verify payment. No new AI data or eval behavior.

E10-04: pinned Golden set dataset revisions on Hugging Face are mirrored to versioned
S3 object storage (RustFS locally) with SHA-256 checksum verification. Live eval runs
download only immutable 40-character hex commit hashes, reject corrupt or unrelated
fallbacks, and fall back to the verified mirror during Hugging Face outages. Eval
reports are retained for 90 days as CI artifacts. No learner data is created, mirrored,
or held; account deletion/export policies are unaffected.

E10-06: Gate AI promotion on reproducible live samples. Evaluation reports record case,
revision, provider, usage, budget, and thresholds with 90-day retention as CI artifacts.
Live sample promotion requires explicit credentials and passing relevant cases; absence
of secrets reports explicit missing-secret status and keeps feature activation disabled
without fabricating a pass. Provider budget accounting halts execution when the configured
eval budget is reached. Critical safety, ledger, and cost violations reject the run immediately.
No learner data is created, mirrored, or sent; account deletion and export policies are unaffected.

Owner specs are authoritative for collection and deletion. Every feature adding
data must update this table and its restore checks. Bootstrap currently creates
`learners`, email-code auth/profile/session tables, `credit_entries`, immutable `pricing_versions`, Goose/River metadata and River's queue tables;
the other product records below are planned. E11-01 implements the local nightly
worker dump/upload and synthetic recovery proof; cloud keys, lifecycle policies
and production drills still require provisioning. See [backup tooling](../infra/backup/README.md).

| Store | Data held | Backup method | Retention / deletion | Owner spec |
| --- | --- | --- | --- | --- |
| Device download library index (`localStorage`, `duolify:download-index:<learner ID>`) | Course IDs, lesson IDs, and completion timestamps for offline course playback | Disposable; never backed up; server subscription terms and object storage are authoritative | Cleared on logout, account deletion, or explicit storage clear; bounded by device storage quota (max 50 lessons, 100 MiB per account) | [download-entitled-offline-course-library](../openspec/changes/download-entitled-offline-course-library/design.md) |
| Postgres `lesson_playback_sync_events` | Non-authoritative playback progress events with action keys unique per (learner_id, action_key), manifest version, slide ID, bounded time and UTC occurred_at clamped to 2000-01-01 through server time + 2 minutes | Nightly encrypted general dump, 14-day retention; populated backup fixture compares full rows. Live rows are purged 30 days after `created_at` by the worker `row_retention` sweep (`PLAYBACK_SYNC_EVENT_RETENTION`); the authoritative position lives in `lesson_playback_positions` | Read/export for authenticated owner only; immediate account/lesson deletion cascades; restore deletion tombstones erase | [synchronize-offline-playback-progress](../openspec/changes/synchronize-offline-playback-progress/design.md) |
| Device pending sync queue (`localStorage`, learner UUID + lesson ID) | Non-authoritative playback progress events pending server acknowledgment | Disposable; never backed up; server reconciliation is authoritative | Retained until server acknowledgment or permanent event rejection; transient failures retry in bounded batches; cleared on logout or account change | [synchronize-offline-playback-progress](../openspec/changes/synchronize-offline-playback-progress/design.md) |
| Postgres `course_brief_revisions` | Immutable learner-owned confirmed Course briefs, content hash, brief schema version and expiry; v2 includes duration, days/week, Lesson length/styles and nullable Character ID; no transcript. Legacy JSON/hashes stay unchanged | Nightly encrypted general dump, 14-day retention; populated backup fixture compares full rows; anonymizer redacts the entire brief including preferences and Character ID | Full-row read/export for authenticated owner only; expires after 30 days, nightly pre-backup purge (within 24 hours); immediate account cascade and restored deletion tombstones | [E2-06 change](../openspec/changes/clarify-course-brief/design.md), [CB02 contract](../openspec/changes/course-builder-chat/design.md) |
| Postgres `course_replan_proposals` | Learner-owned immutable replan proposals for remaining private course lessons, input snapshot, result outline, typed diff, attempt metadata, and decision state; unique quote links reconnect without generation | Nightly encrypted general dump, 14 days; populated full-row restore comparison and restored account-erasure checks | Owner-only read/export; course/account deletion cascades; purged seven days after 24h expiry or confirm/discard decision; restore deletion tombstones erase. Quotes/reservations/usage retain separate financial policy without learner text | [E16-07 contract](../openspec/changes/course-steering/design.md) |
| Postgres `outline_proposals` | Learner-owned immutable draft/base revision, request, typed diff, result, usage references and Apply/Discard/Undo decision snapshot; unique quote links reconnect without generation | Nightly encrypted general dump, 14 days; populated full-row restore comparison and restored account-erasure checks | Owner-only read/export; draft/account/brief deletion cascades; brief 30-day expiry with nightly pre-backup purge (within 24 hours); restore tombstones replayed before serving. Quotes/reservations/usage retain separate financial policy without learner text | [E2-08 contract](../openspec/changes/outline-chat-change/design.md) |
| Postgres `tutor_threads`, `tutor_messages`, `tutor_turns` | Learner-owned Course tutor threads, message text (user and assistant; `complete`, `interrupted` or `stopped` prefix) and text-free turn rows binding an idempotency key and quote to one charge, with its `end_reason`, the settling reservation `job_id` (no foreign key, so credit rows keep their financial retention after erasure) and a `usage_estimated` flag for usage estimated from delivered bytes; a turn that delivered nothing keeps a text-free `released` tombstone so owner Stop stays idempotent; written only inside the settlement transaction | Nightly encrypted general dump, 14 days; populated full-row backup comparison and restored deletion checks | Export/read for the owning learner only (others get 404); per-thread deletion (owner only) removes its messages and turn message references at once in one transaction, writes a text-free tombstone replayed after restores, and excludes them from later context; account erasure cascades within 30 days; message text never reaches PostHog, logs or analytics properties (`tutor_reply_stopped`/`tutor_reply_failed` carry ids, reason and counts only); the owner can read a stored partial by turn key, others get 404 |
| Postgres `lesson_teach_backs` | One optional session per Learner and Lesson, with its turn, current follow-up or rubric summary, and explanations while in progress | Nightly encrypted general dump, 14 days, with a populated restore fixture. The anonymized drill clears explanations and responses. | Learner export includes the transcript and result without processing metadata. The Lesson or account deletion cascades. The API clears explanations on completion and the row retention worker clears abandoned explanations after 30 days of inactivity. Analytics receives the Lesson ID and coverage. |
| Postgres `topic_schedules`, `review_sessions`, `review_answers` | Per-(Learner, Course, topic) spaced-review schedule (`step`, `due_at`, `successes`, `retired_at`), daily Review sessions and answers with optional confidence enum (`sure`, `think_so`, `guess`, `none`) | Nightly encrypted general dump, 14 days, with a populated restore fixture. The anonymized drill clears `review_sessions.questions`. | Learner export includes schedules, review sessions and answers. Course, Lesson or account deletion cascades. Analytics receives only `confidence_tapped`, `review_started` and `review_completed` counts/enums with no learner or question text. |
| Postgres `lesson_interaction_answers` | One row per platform-paid Explain why or Free recall grade: kind, input (text or voice), the Learner answer text, per key idea grades, misconception flag and coverage | Nightly encrypted general dump, 14 days, with a populated restore fixture. The anonymized drill clears the answer text. | Learner export includes every row. The Lesson or account deletion cascades. The row retention worker clears the answer text after 30 days and the grades after 90 days. The row itself stays as a text-free quota counter so the 3-grades-per-Lesson cap survives the purge, and cascades with the Lesson or account. Analytics receives only Lesson ID, coverage, skipped and input. |
| Postgres index `lesson_slides_fts` (derived) | Full-text index over `lesson_slides` narration and stripped HTML, used by tutor retrieval to find source passages in older lessons of the same Learner and Course; it stores no data of its own and is rebuilt with `REINDEX INDEX lesson_slides_fts` (or by restore) from the backed-up slides. Retrieved excerpts, summaries and the assembled prompt are built per turn, never persisted, and never sent to analytics (only counts, `envelope` and `cache_class` are) | Rebuilt from the nightly dump of `lesson_slides` (no separate backup needed); restored index existence and reindex checked in the chat integration test | Rows disappear with their lesson, course or account deletion (cascade); deleted lessons and threads cannot be retrieved or summarised; queries are keyed by learner and course and parameterized | [tutor-chat](../openspec/specs/tutor-chat/spec.md) |
| Postgres `outline_drafts` | Learner-owned edited sample outline with stable IDs, revision, last 50 pre-edit snapshots/focus IDs and exact confirmed snapshot/hash; includes recovery copies; `clarifications` (LQ-4): up to 3 `{question_id, question, answer}` values sent to the Course planner as untrusted data, never to analytics; same retention, export and erasure as the draft; blanked in backup anonymization | Nightly encrypted general dump, 14 days; populated full-row backup comparison and restored deletion checks | Authenticated owner read/export; explicit draft deletion, immediate account/brief cascades; brief expires 30 days after creation and pre-backup purge bounds lifetime; reapply restore tombstones before serving | [E2-07 contract](../openspec/changes/edit-sample-outline/design.md) |
| Device outline working copy (`sessionStorage`, learner UUID + brief revision) | Unsaved snapshot, undo stack and original expected revision for failed-save/navigation recovery | Disposable; never backed up; synchronized Postgres draft is authoritative | Same signed-in learner and tab only; cleared after successful save or tab close; stale recovery must pass server CAS | E2-07 |
| Device session `course-brief:<learner UUID>` | Unconfirmed brief, composer and guided state | Disposable; no server backup or text in URLs | Session lifetime, survives navigation/auth/shop return for same UUID; removed by account erasure; isolated between learners | [E2-06 change](../openspec/changes/clarify-course-brief/design.md) |
| Postgres | `learners`, `auth_identities` (normalized email), `auth_provider_identities` (Clerk user id as `subject` plus the Clerk-verified email; unique subject binding, one Clerk user per Learner; ADR 0016), `auth_oauth_attempts` (SSO hand-off: HMAC state hash, PKCE challenge, exact deep-link redirect, Learner id and Clerk user id once handed off, locale/time zone/analytics opt-out for first sign-in, 10-minute expiry; purged from nonproduction backups), `learner_profiles` (device locale/time zone; optional current goal, topic, background, level, daily minutes/XP, reminder enabled/local time; setup completion; appearance, motion, narration, narration speed, captions, text size, UI sounds, haptics and analytics consent; age confirmation timestamp), `auth_codes` (purpose-keyed HKDF HMAC hashes, AES-GCM sealed OTP ciphertext, resend timestamp, expiry and attempts), `auth_sessions`, `auth_refresh_tokens` (SHA256 hashes; AES-GCM sealed successor ciphertext usable only in the 5-second race window), `auth_rate_limits` (HKDF-keyed HMAC email/IP keys; nullable email_hash for per-email delivery cross-reference) | Full encrypted nightly dump to separate backup bucket; Railway volume snapshots; custom-format dump/restore fixture compares complete provider-subject bindings, OAuth attempts, learner context and auth state, including a synthetic Clerk user id | SSO attempts expire after 10 minutes and are single use; provider bindings and attempts cascade with Learner deletion. Attempts and bindings never hold a Clerk session token or any provider token; the Clerk first name is stored as the Learner display name only at account creation, and later sign-ins resolve by Clerk user id whatever the email. Codes expire after 10 minutes/five attempts; rate windows expire after one hour; sessions and refresh secrets expire after 30 days, access JWTs after 15 minutes. Expired codes/rates/sessions are pruned on code requests; OAuth attempts are pruned when a new attempt starts; expiry is enforced on every use. Identity/profile/session/token rows cascade with Learner deletion; identity deletion removes pending codes by email and clears related rate-limit keys. Rate keys contain no reversible identity and expire within one hour. Successor ciphertext is a sealed copy of the issued successor token pair, usable only during the 5-second grace window to tolerate concurrent refresh. Code-request maintenance clears it after grace; until maintenance it remains encrypted in the session rows and encrypted backup snapshots. It expires with the parent token and is never the sole copy of a credential. Personal data is removed within 30 days; encrypted backup copies roll off after 14 days. No profile history or draft answers are stored. Authenticated profile export returns current context and settings only. Restore checks compare every context field, profile setting/consent, provider binding and OAuth attempt, and verify cascade deletion, hashes, defaults, refresh replay, revocation and authentication expiry. Profile API/unit checks verify explicit confirmation, partial clear and preference preservation. Web sessions (persist-web-session): the refresh credential reaches the browser only as the `HttpOnly; Secure; SameSite=Strict; Path=/` cookie `__Host-duolify_refresh` (no Domain, Max-Age = remaining session life), never in a response body, `localStorage` or `sessionStorage`; the access token stays in memory; no new table, and rotation, reuse revocation and erasure evidence are the same as for native sessions. Session families use the existing auth_sessions table; GET /v1/auth/sessions returns only owned active IDs, timestamps and current-device flags. Individual/all-device DELETE updates revoked_at; protected requests read Postgres directly with no authorization cache. No email, IP or user-agent device labels are collected. | [clerk-sso-sign-in](../openspec/changes/clerk-sso-sign-in/specs/accounts/spec.md), [confirm-learner-context](../openspec/changes/confirm-learner-context/specs/learner-profile/spec.md), [email-code-sign-in](../openspec/changes/email-code-sign-in/specs/accounts/spec.md), [persist-settings-analytics-consent](../openspec/changes/persist-settings-analytics-consent/specs/learner-profile/spec.md), [learner-profile](../openspec/specs/learner-profile/spec.md), [data-backup](../openspec/specs/data-backup/spec.md) |
| Postgres | Append-only `credit_entries` (with nullable `learner_id`, SHA-256 `owner_reference`, `pricing_version`, and auditable `provenance` metadata; kinds `daily_grant`, `purchase`, `subscription_grant`, `spend`, `reserve`, `release`, `refund`, `expire`, historical `reward`); `credit_timezones` (with nullable `learner_id`, SHA-256 `owner_reference`, `time_zone`, and 24-hour delayed `effective_at`); derived available and bucket totals | Same dump; PITR where available; reconcile balances with sum of entries after restore; restore fixture asserts exact counts, balances, `pricing_version`, `provenance`, and timezone effective dates preservation; profile writes atomically initialize timezone history and delay changed zones by 24 elapsed hours | Retained at least 7 years per credits spec and financial accounting requirements; preserve financial records while removing/anonymizing personal fields (learner_id nulled, owner_reference assigned); provenance, pricing version references, and timezone history preserved with entries; no UPDATE/DELETE/TRUNCATE permitted on ledger or timezone rows | [credits](../openspec/specs/credits/spec.md), [account-privacy](../openspec/changes/export-delete-account-data/specs/account-privacy/spec.md) |
| Postgres `credit_usage` | Content-free attempt and routing audit records: provider, model, latency, attempt count, fallback flag, sanitized `error_code`; no prompt, completion or private error text | Nightly encrypted financial dumps, 35-day snapshot rotation; restore comparison of immutable attempt records | Retained 7 years per financial audit policy; joins `credit_jobs`; account deletion severs learner identity to SHA-256 pseudonym | [bound-model-routing-failures](../openspec/changes/bound-model-routing-failures/proposal.md) |
| Postgres | `account_deletion_tombstones` (SHA-256 pseudonym, requested_at, applied_at), `posthog_person_deletion_requests` (distinct_id UUID, requested_at, attempts, last_attempt_at; queued in the erasure transaction and drained by the River job `posthog_person_deletion` every 10 minutes through the PostHog private API (`persons/bulk_delete`, events and recordings included; no match counts as done); the job is not scheduled and PostHog is never called without `POSTHOG_PROJECT_ID` and `POSTHOG_PERSONAL_API_KEY`; the public `POSTHOG_API_KEY` is never used for deletion; failures are logged with counts only), `clerk_user_deletion_requests` (Clerk user id, requested_at, attempts, last_attempt_at; no learner id; queued in the erasure transaction because the id cascades away with the learner, drained by the River job `clerk_user_deletion` every 10 minutes through the Clerk Backend API, a 404 counts as done; emptied from nonproduction backups; the job is not scheduled and Clerk is never called without `CLERK_SECRET_KEY`) | SQL replay cache included in database dumps; authoritative immutable object intents live outside restored data and are merged via `ReplayDeletionLedger` before HTTP listeners open | Retained indefinitely to prevent restored backups from resurrecting deleted accounts; PostHog requests deleted once PostHog accepts or reports the person gone; Clerk requests deleted once Clerk accepts or reports the user gone | [account-privacy](../openspec/changes/export-delete-account-data/specs/account-privacy/spec.md), [data-backup](../openspec/specs/data-backup/spec.md) |
| Backup object store `account-deletions/v1/<SHA-256>.json` | Immutable JSON containing only `learner_reference` (SHA-256 learner UUID); no UUID, email, text or timestamp | Authoritative ledger outside database dumps; never restored/replaced from a dump; indefinite retention, excluded from 14/35-day backup expiry | Atomic conditional Put before erasure; deterministic key makes retries/concurrent writes idempotent. No delete API. Startup migrates existing SQL tombstones, checks restored learner hashes, and reapplies erasure before listening; errors prevent serving. A durable intent remains authoritative if the subsequent SQL transaction fails. Real pre-deletion dump/restore fixture proves accounts stay deleted. | [review privacy contract](../openspec/changes/harden-account-privacy-review/specs/account-privacy-review/spec.md) |
| Postgres | River jobs, queue/leader metadata, Goose/River migration versions; `database_backup` args contain only a UTC date | Included in full database dump; validate schema versions and retry safety on restore; backup date survives retries across midnight | River cleanup policy; no learner content or credentials in backup/dummy jobs. Backup jobs use three attempts and a separate bounded queue | [data-backup](../openspec/specs/data-backup/spec.md), [ADR 0003](adr/0003-data-stores.md) |
| Postgres | Immutable `pricing_versions`: approved version, effective time, JSON action prices, packs, plans, benefits, limits, optional `design_chat_decision` gate metadata, and development-only synthetic product mappings; append-only `pricing_version_cancellations` and `pricing_activation_events` record cancellation and once-only activation | Included in full nightly encrypted database dumps; financial snapshots rotate after 35 days; resolver equality, cancellation and activation history, and action flags checked by a custom-format dump/restore integration test | Financial catalogue, schedule, cancellation and activation history retained at least 7 years in the live DB and subsequent dumps; UPDATE/DELETE/TRUNCATE refused; no learner/admin identity or content, so account deletion retains the catalogue unchanged | [pricing-config](../openspec/changes/pricing-config/specs/pricing-config/spec.md), [ADR 0007](adr/0007-credits-and-payments.md), [ADR 0012](adr/0011-owner-decisions-2026-11-09.md) |
| Postgres | `pricing_admin_grants`, mutable `pricing_drafts` (including rollback ancestry), append-only `pricing_audit` with one-way SHA-256 actor IDs and private operator `override_reason`, plus `auth_sessions.reauthenticated_at` for recent-auth checks | Included in full nightly encrypted financial dumps; restore fixture compares grants, scheduled and rollback draft ancestry, cancellation, activation and audit rows alongside approved pricing | Drafts, approved versions, schedules, cancellations, activation markers and audit are retained at least 7 years. Audit actor UUIDs are pseudonymized before insertion; admin deletion removes the grant and pseudonymizes draft actor IDs while preserving pricing history. Audit UPDATE/DELETE/TRUNCATE is refused. Anonymous/non-admin denied requests share a per-process sample of at most one immutable row per minute; authenticated granted-admin actions retain full audit. The bounded sampler retains no IP or request payload. Authenticated account export includes pricing_admin_grants for granted administrators. | [pricing-admin-workflow](../openspec/changes/pricing-admin-workflow/specs/pricing-admin-workflow/spec.md), [account-privacy](../openspec/changes/export-delete-account-data/specs/account-privacy/spec.md), [ADR 0011](adr/0011-owner-decisions-2026-11-09.md) |
| Postgres `pricing_verification_evidence` | Immutable snapshots of actual per-environment Stripe mapping checks, App Store/Google Play identifier syntax checks, trusted economics minima, measured action costs, and SKU margin calculations (explicit synthetic-mode marker when the development fake is selected); strictly no learner text, prompt text, or provider API credentials | Included in full nightly encrypted database dumps; financial snapshots rotate after 35 days; verified by backup restore suite | Retained at least 7 years in the live DB and subsequent dumps per financial accounting requirements; immutable trigger prevents UPDATE and DELETE | [E12-07 contract](../openspec/changes/verify-external-mappings-and-catalogue-economics/proposal.md) |
| Browser session storage | Last known public pricing DTO with version/effective time and its ETag; exposure dedupe keys scoped to UUID/session/surface/version | Disposable cache; pricing recovered and revalidated from API; no backup | Session lifetime; offline prices explicitly labelled; no learner content, provider mappings or payment details. Clear cache and dedupe keys with the browser session; restore checks verify an empty session starts from the API. | [pricing-config](../openspec/changes/pricing-config/specs/pricing-config/spec.md), [analytics](../openspec/specs/analytics/spec.md) |
| Postgres `lesson_generations`, `generated_lessons`, `lesson_slides`, `lesson_questions`, `lesson_retry_pools`, `lesson_completion_outbox`, `lesson_completion_summaries`, `lesson_test_variant_snapshots` | Lesson generation job state and private resumable validated-result/usage checkpoint (cleared atomically on completion or failure), validated Motion HTML slides with taught topics, plain-text narration, original questions, private pre-generated retry pools, authoritative pass completion outbox, completed lesson summaries with weak topics, and served retry variant provenance and instruction snapshots | Nightly encrypted general dump, 14 days; populated full-row backup comparison and restored deletion checks | Read/export for authenticated owner only; account and course deletion cascade; account deletion within 30 days | [E4-07 change](../openspec/changes/handle-exhausted-retry-pools/design.md) |
| Postgres `lesson_test_sessions`, `lesson_test_answers`, `lesson_test_answer_operations` | Lesson test sessions, question queue with opaque single-use IDs and private source/original references, per-question resolutions, submitted answers (`lesson_test_answers.kind` is `test` or `review`; a `review` answer also carries `source_lesson_id`, the earlier Lesson it came from), operation keys bound to session/lesson/question/choice and correctness; one in-progress session per learner and lesson. Review questions (up to 2 per test, lesson-quality-pipeline D8) are copies of stored retry-pool variants of earlier passed Lessons, kept as `lesson_test_variant_snapshots` rows with `source = 'review'`; they never count toward the pass and add no generation call or Credits | Nightly encrypted general dump, 14 days; populated backup comparison | Sessions and answers: life of account. `lesson_test_answer_operations` rows (idempotency keys and replay payloads) are purged 7 days after `created_at`, never sooner than `LESSON_TEST_SESSION_TTL`, by the worker `row_retention` sweep (`LESSON_TEST_ANSWER_OPERATION_RETENTION`). Delete within 30 days of account deletion via learner cascade | [E4-04 change](../openspec/changes/resume-and-replay-lesson-test-sessions/design.md) |
| Postgres `league_groups`, `league_memberships` | Weekly league groups (week, tier, slot counter; no personal data) and each Learner's per-week membership (group, tier, slot). Weekly XP is never stored: it is summed from `xp_events` by local date. Group peers see only display name and weekly XP | Nightly encrypted dump; populated backup fixture compares full rows and recomputes weekly XP after restore | Memberships export with the account and are deleted with it within 30 days; groups hold no personal data and are removed with their last week's data | [gamification](../openspec/specs/gamification/spec.md) |
| Redis `league:<group>` | Disposable sorted-set ranking cache (Learner UUID member, composite XP/slot score), 60 second TTL | No backup; rebuilt exactly from Postgres on a miss, a size mismatch or an outage | Expires on its own; no names or content | [gamification](../openspec/specs/gamification/spec.md) |
| Postgres `league_week_results`; `league_groups.finalized_at` | One frozen row per Learner and finished league week: group, tier before and after, final rank, member count, weekly XP and outcome (promoted, demoted, stayed); the row id is derived from Learner and week so a rebuilt result keeps its analytics `event_id`. Finalization runs once per group after every time zone has left Sunday (Monday 12:00 UTC). No names, text or Credits | Nightly encrypted dump; populated backup fixture compares full rows and recomputes the weekly XP from restored `xp_events`. After a restore, rollover and finalization rebuild streak, freeze and league projections from `xp_events` with no new rewards (streak history silent) | Exported with the account and deleted with it (cascade) within 30 days; account-life `xp_events` stay the source | [gamification](../openspec/specs/gamification/spec.md) |
| Postgres | XP events, streaks, freezes, daily goals | Nightly dump; source for rebuilding Redis | XP events for account life; personal rows deleted within 30 days of account deletion | [gamification](../openspec/specs/gamification/spec.md) |
| Postgres | Friends, requests, blocks, friend streaks and nudges (see E6-07 section) | Nightly dump | Remove relationships and end shared streak on account deletion; personal rows within 30 days | [friend-streaks](../openspec/specs/friend-streaks/spec.md) |
| Postgres `quick_note_chat_sources`, `tutor_thread_deletion_tombstones` | Provenance ids for notes saved from tutor replies (cleared and flagged unavailable when the thread is deleted) and text-free thread deletion tombstones | Same nightly encrypted dumps; populated fixture compares full rows and restore re-applies tombstones | Provenance exported with the Learner's notes and erased with the account; tombstones carry no Learner link or text and are pruned after 35 days | [E8-05 change](../openspec/changes/delete-tutor-threads-save-replies/design.md) |
| Postgres `quick_notes` | Learner-owned raw notes, stable action key, course/lesson/slide references, status, review flag, reviewed timestamp, optimistic concurrency version and raw_version | Full nightly encrypted database dumps, 14-day retention; populated backup fixture compares full rows | Authenticated owner read/export; deleted with the account within 30 days; restore tombstones erase before serving | [E9-01 change](../openspec/changes/e9-01-save-raw-quick-notes/design.md), [E9-03 change](../openspec/changes/e9-03-resume-pending-enrichment/design.md), [E9-04 change](../openspec/changes/e9-04-find-review-export-notes/design.md), [quick-notes](../openspec/specs/quick-notes/spec.md) |
| Postgres `bookmarks` | Learner-owned unique lesson/slide bookmarks, stable action key, course/lesson/slide titles | Full nightly encrypted database dumps, 14-day retention; populated backup fixture compares full rows | Authenticated owner read/export; deleted with the account within 30 days; restore tombstones erase before serving | [E9-05 change](../openspec/changes/e9-05-bookmark-lessons-and-slides/design.md), [bookmarks](../openspec/specs/bookmarks/spec.md) |
| Postgres | Tutor chat threads/messages; enrichment tags/links | Nightly dump | Per-item deletion where supported; account deletion within 30 days | [tutor-chat](../openspec/specs/tutor-chat/spec.md) |
| Redis | Disposable session/cache entries, rate limits, cached balances, leaderboards and streak counters | No backup; rebuild from Postgres | TTL or eviction; never sole copy of product data | [data-backup](../openspec/specs/data-backup/spec.md), [gamification](../openspec/specs/gamification/spec.md) |
| S3 application bucket (Cloudflare R2 `duolify-assets` in staging/production; RustFS locally) | Motion HTML slides, manifests (including static slide explanations), lesson assets, versioned narration audio and alignment (`lessons/narration/v1/<sha256>/audio.wav`, `alignment.json`); optional golden-set mirror | Object versioning locally only (R2 has none; the nightly DR copy to `dr/lesson-assets/` in the backup bucket is the second copy); tracked regeneration jobs | Match owning course/account deletion (per object class: see "Object storage erasure by class" at the end of this file); object-version expiry policy must be specified before real data | [lesson-player](../openspec/specs/lesson-player/spec.md), [course-creation](../openspec/specs/course-creation/spec.md) |
| S3 separate backup bucket | age-encrypted custom Postgres dumps at `YYYY-MM-DD/schema-<Goose version>.dump.age`; includes learner, append-only ledger and migration/queue state | Worker at 02:00 UTC plus startup catch-up; public X25519 recipient only, conditional whole-object upload, no multipart remnants. Production and staging store the dumps on Cloudflare R2 (`duolify-backups`, no bucket versioning; ADR 0015) with the WAL archive and nightly DR copy as further layers; Railway is not used | General backups 14 days; financial backup policy 35 days per ADR 0011. API has no backup access; writer can read/put but cannot delete or administer buckets. Separate retention administrator owns expiry; cloud lifecycle automation remains a follow-up | [data-backup](../openspec/specs/data-backup/spec.md), [ADR 0011](adr/0011-owner-decisions-2026-11-09.md) |
| Worker temporary filesystem | Ciphertext-only private staging file (0600); no plaintext database archive | Disposable, never a recovery source; removed on success, dump failure and upload failure | One bounded job (30 minutes, at most 4 GiB encrypted output); container filesystem is ephemeral after abnormal process termination | [worker backup change](../openspec/changes/worker-database-backup/design.md) |
| Local RustFS IAM metadata | Separate application, backup writer and root/retention identities and policies; local fixture secrets are environment settings | Reprovisioned by the development-only initializer; production IAM/keys managed separately | Never pass root or backup credentials to API containers; private age recovery key is never in worker images or environment | [worker backup change](../openspec/changes/worker-database-backup/design.md) |
| Device OS credential store / browser session fallback | Access/refresh token pair in desktop OS keyring through fixed-service Tauri commands; web build only uses sessionStorage with an in-memory fallback. Analytics preference is a non-secret local boolean. Native mobile storage fails closed pending a supported implementation. | Credentials excluded from app backups; reissued by email-code sign-in | Logout revokes server session and deletes device credentials. Browser fallback ends with the browser session. No localStorage tokens; native keyring failures never fall back to browser storage. | [email-code-sign-in](../openspec/changes/email-code-sign-in/specs/accounts/spec.md), [ADR 0004](adr/0004-auth.md) |
| Device cache | Cached slide copies | Disposable cache; never the sole copy of lesson assets | Cache eviction/logout | [lesson-player](../openspec/specs/lesson-player/spec.md) |
| Hugging Face + S3 mirror + CI artifacts | Golden-set revisions; eval reports | Versioned dataset; verified pinned SHA-256 mirror in S3 (RustFS locally); reports as CI artifacts | Keep dataset revisions; eval artifacts 90 days | [ai-reliability](../openspec/specs/ai-reliability/spec.md) |
| PostHog | Product events, backup/drill results, AI token/latency metadata; `quick_note_created` (entry_point, length only), `quick_note_enriched`, `quick_note_enrichment_failed`, `quick_note_reviewed`, `quick_note_deleted` (note_id only), `ui_sheet_opened` (sheet_id), `ui_control_activated` (control_id, screen, surface, course_id), `bookmark_added`, `bookmark_removed`, `bookmark_opened` (target_type); no note/chat/profile text or search queries | Derived store; never sole product-state copy | Project-plan event retention; request person deletion on account deletion; no note/chat/profile text | [analytics](../openspec/specs/analytics/spec.md) |
| API, worker and engine JSON logs/traces | Opaque server request/trace/span IDs, fixed operation/outcome, elapsed time; worker attempt and safe alert records; no tokens, bodies, URLs, prompts, private text or provider errors | Derived, excluded from recovery; source/config recovered from Git | Docker size rotation: 10 MiB × 3 files per service; deletion/recreation discards telemetry. No learner identity linkage. Production collectors must enforce equivalent bounds | [E11-04 observability](../infra/observability/README.md) |
| Postgres River job metadata | Validated request_id, trace_id and parent span_id under correlation; backup args remain UTC date only | Existing encrypted nightly database dumps; focused synthetic dump/restore compares the metadata of a completed retried job | Existing River terminal-job cleanup; no learner ID or content. Legacy jobs get fresh correlation; account deletion needs no new personal-data store | [E11-04 change](../openspec/changes/trace-requests-workers-alerts/design.md) |
| Private operational metrics and incident memory | Fixed-label call/error/duration/alert counters; bounded dedupe keys for terminal jobs and dependency outage state, independent of PostHog | Disposable memory and derived Prometheus volume; scrape/alert config and dashboard queries in infra are Git-backed | In-process counters reset on restart; dedupe capped at 4096 keys. Collector metrics expire after seven days or 256 MB; deletion/recreation resets the derived store | [E11-04 observability](../infra/observability/README.md) |

The `character_create_decision` field in versioned Pricing config JSON records
ADR 0013's owner-approved pricing gate. It contains no identity or learner text;
existing full-dump coverage, seven-year financial retention and identity-free
catalogue deletion policy apply. No learner table or column is added.

Pricing administrator grants are included in account exports and the learner-table
deletion classification; the focused privacy fixture seeds a grant, checks its
export and verifies its existing ON DELETE CASCADE policy removes it.

Postgres recovery objectives are RPO 24 hours and RTO 4 hours. Restoring a backup
into non-production requires prior anonymization. E1-07 implements the explicit
financial retention and anonymization design: on account deletion, `credit_entries.learner_id`
and `pricing_quotes.learner_id` are set to null while preserving a SHA-256 `owner_reference`
for lawful seven-year financial retention; `pricing_admin_grants` are revoked and erased, while
`pricing_drafts` actor references are pseudonymized and immutable `pricing_audit` history is retained.
Personal rows cascade-delete immediately. Immutable external deletion intents are merged into the SQL tombstone replay cache after restore before traffic is served. Export/delete require a live session authenticated in the preceding 15 minutes and independent per-learner limits of three attempts per action per hour. Refresh does not extend authentication freshness; encrypted export remains passphrase protected.

E11-01 recovery checks decrypt an actual worker-image backup into a different
synthetic database, compare complete non-empty identity/profile/code/session/
refresh-token/rate-limit rows (including hashes, expiry and analytics preference),
reject an expired restored code, and check Goose/River metadata, exact learner/ledger counts and
balance (120 - 35 = 85), compare the complete approved pricing catalogue, and
reject ledger/catalogue UPDATE/DELETE/TRUNCATE after restore. Archive names and
restored schema versions must match the fixture's applied migration version.
The suite also retries interrupted uploads, verifies one complete object and
checks that writer and API identities receive AccessDenied on backup deletion.
No production data is restored to local development by these tests.

E13-01 client theme foundation: `docs/design/tokens.json` is the authoritative
light/dark token artifact; the client imports `docs/design/theme.css` directly.
Tokens, component sources and licensed bundled Nunito WOFF2 assets are Git-backed
and restored together from the same revision. Course responses, search input and
the optional E1-06 analytics context stay in memory and disappear when the app
closes; this slice adds no device persistence or learner-data deletion work.
Existing API course retention and backup policies still apply. UI analytics use
stable control IDs only and remain silent without an enabled UUID context.

E13-02 application shell: navigation selection, per-route scroll positions and
responsive layout state are disposable memory only. Resizing keeps the same
route and editor tree. The current slide and return course survive Exit/reopen
within the shell session. Recreating the router/host resets local state; no local
storage, database or backup job is added. Feature owners remain responsible for
durable drafts and deletion. Shell source and its OpenSpec/canvas references are
restored together from Git. Focused tests recreate hosts to verify draft disposal
and check that private route IDs/queries never enter screen/navigation analytics.

E13-03 shared guided-chat components and authored fixtures are Git-backed under
`apps/client/src/features/design/chat/` and `sheet/`. Restore component, fixture,
and token sources from the same Git revision, then build via `mise run client:build`.
The standalone `guided-chat.html` harness keeps chat/composer, summary, outline,
Undo history and sheet drafts only in React memory. Unmount or reload deletes
these inputs and restores authored defaults (covered by the focused integration
and browser checks). No database, object-storage or device persistence is added;
no additional persisted-data restore/deletion checks are needed. PostHog receives
only allowlisted UI control/sheet IDs and common identity properties through the
existing opt-out boundary; no learner content or duplicate API outcomes.

E12-02 action quotes: Postgres `pricing_quote_policies` extends each immutable
Pricing config version with token-class nanodollar rates, model/context/voice
allowlists, conversion and TTL. `pricing_quotes` stores the complete immutable
terms, component ceilings, eligible bucket, request counts, expiry and a version
foreign key; `pricing_quote_consents` records approval independently of wallet
reservations. All three tables are financial history retained at least seven
years in the live database and fresh encrypted nightly dumps (35-day snapshot
rotation per ADR 0011). Account deletion nulls the learner FK while preserving a
SHA-256 pseudonymous owner reference. No prompt, topic, note or chat text is held.
Backup fixtures include non-empty accepted quotes and compare full restored rows,
version policy and consent; restored history rejects mutation. Focused deletion
checks verify quotes survive with null identity. Client quote state is disposable
React memory; no device quote persistence. Existing AI eval/fallback gates apply;
quote creation makes no provider call.

E1-04 session recovery retains safe drafts only in the mounted feature tree, hidden
and inert while authorization is unavailable. Reauthentication as a different
Learner remounts the feature tree. Shared refresh work and serialized SecureStore
writes prevent stale responses from restoring credentials after logout. Navigation
and focus recheck authorization. Explicit sign-out removes device credentials only
after server revocation succeeds; offline failures retain them for Retry. No device
secret or draft is added to server backups. The encrypted worker restore fixture
includes consumed refresh hashes and a revoked family and proves they cannot
restore access; learner deletion still cascades families and refresh hashes.

E13-04 localization and appearance: typed English/Arabic messages and expansion
fixtures live in Git with the semantic tokens. Restore them from the same commit
and run `mise run client:test-localization` and `mise run client:build`.
Locale, appearance and motion choices are disposable React host memory by default;
no local storage or learner text is written. The `PreferenceAdapter` boundary lets
E1 supply validated account preference load/save/clear when available. The mounted E1 account supplies the initial locale;
appearance and motion have no durable E1 API yet. Adapter exceptions keep the local
choice and expose retry/reset; reset clears the adapter and restores defaults.
Focused tests cover adapter restore, allowlisted saves, clear/reset, corrupt input
and host recreation. Account deletion/logout must clear any future E1 adapter;
these components never copy chat, summary or outline text into it. Existing feature
retention, backup, evaluation and fallback gates continue to apply.

E1-11 setup chat: setup chat transcripts, quick replies and live summary drafts are
disposable React state in client memory only and are never persisted to Postgres, Redis,
or object storage. Confirmed profiles write to the existing `learner_profiles` table
via canonical `POST /v1/me/profile` under existing 14-day backup and account deletion
cascade policies. No chat or profile text enters PostHog; analytics emits only event
metadata and token counts (`$ai_generation`, `ui_control_activated`). Development pricing
key `setup_chat` is inserted into immutable `pricing_versions` (`usd-dev-unapproved`,
`approved=false`, 0 credits) with existing 7-year financial retention.

E7-03 adds `credit_jobs` (quote, source owner pseudonym, job state, dates, deadline
and finalized amounts), immutable `credit_allocations` (component/source holds),
immutable `credit_usage` (content-free per-attempt provider/model/cache/token/
character/fallback counters), `credit_cost_counters` (held and spent integer USD
nanodollars), immutable `credit_artifacts` (opaque component delivery deduplication)
and `credit_outbox` (deduplicated content-free financial events). These are
financial records in encrypted nightly dumps, with 35-day backup rotation and
seven-year database retention. Nonempty settled and pending jobs, every new table,
exact balances and immutable rows are compared in the restore fixture. Postgres
counters survive Redis/analytics loss and are never reconstructed from PostHog.
Account export includes all six tables; deletion nulls the two learner FKs while
retaining SHA-256 owner references, source links and the audit trail. Tombstones
replay that same erasure after restore. No prompts or generated learner content
are stored by this boundary. Device reservation state is disposable React state.

E10-03 bounded model routing failures:
Immutable `credit_usage` records per-attempt provider/model/fallback/latency metrics and sanitized categorical `error_code` values (`rate_limited`, `provider_outage`, `timeout`, `cancelled`, `invalid_schema`, `expensive_fallback`, `unknown_failure`). No raw provider prompts, completions, tokens, or private error payloads are logged or persisted. The attempt audit trail joins `credit_jobs` and follows existing financial backup policies: included in nightly encrypted database dumps (age-encrypted, 35-day snapshot rotation, minimum 7-year live retention). Account deletion policies apply without modification: learner links are severed while preserving SHA-256 pseudonymous owner references and financial provenance. PostHog `$ai_generation` events capture sanitized attempt metadata with allowlisted `error_code` and UUID distinct IDs under learner opt-out.
# E7-06 payment fulfillment

E7-07 extends the same receipt/outcome pipeline to monthly subscriptions.
`credit_subscriptions` holds immutable provider/environment/customer bindings via
the original order; `credit_subscription_terms` holds paid invoice references,
funded service-month keys, service periods, Pricing/entitlement version, configured
allowance, benefit/concurrency snapshots and the original ledger grant ID. Both
tables reject UPDATE/DELETE/TRUNCATE. They contain no email, learner content or
direct learner UUID. Account export follows the owned order (including invoice
and lifecycle receipts); deletion and restored tombstones sever the order's
learner link, preserving the financial pseudonym and dedupe history.

These tables enter nightly encrypted Postgres financial backups, retained at
least seven years in the live financial history, with 35-day snapshot rotation.
The nonempty backup fixture compares complete restored rows, reconciles allowance
and entitlements and replays duplicate funding before and after identity deletion.
Entitlements are read from funded periods using database time; Redis wallet caches
remain disposable and cannot extend benefits. Issued plan credits never expire.
Fixture-only management URLs contain no provider secrets or personal data.
No new environment variables or AI behavior are introduced.

`credit_payment_sessions` pins an immutable test-environment Session and configured
price to `credit_checkout_orders`. `credit_payment_inbox` stores only event ID,
event type, environment, Session ID and receipt time. `credit_payment_results`
stores immutable processing outcomes, order references, environment-scoped business
payment keys and the one purchase ledger ID. These financial and dedupe references
are retained at least seven years, covered by encrypted nightly financial snapshots
with 35-day rotation and existing PITR/restore procedures.

`credit_payment_payloads` holds only an allowlisted redacted event envelope, never
customer details, arbitrary metadata, signatures, keys or learner content. It expires
after 30 days; the credit worker prunes it every minute and backup preparation prunes
it before dumps. Expiry never removes immutable inbox or dedupe history. Financial
snapshot rotation may retain a pre-expiry redacted envelope for the documented
35-day recovery window; restore preparation reapplies expiry before serving.

All four tables are exported through the authenticated original order/Session link.
Account deletion and restored tombstones null the order's learner FK and retain its
SHA-256 owner reference. No new payment table stores a learner UUID or email, and
replay after erasure never grants credits or emits analytics. Account erasure and restore tombstone replay release outstanding credit jobs before anonymization, remove their held cost counters, and retain the worst-case provider cost for running jobs with unavailable usage. Restore fixtures include
nonempty rows, full row comparison, immutable-table checks and payment replay checks.
Client recovery uses existing disposable account-scoped order IDs only. No new AI
behavior, prompts or model data are introduced; existing eval/fallback gates apply.

E7-08 adds immutable `credit_subscription_schedule` (funded term, month index,
UTC due date and unique grant key), `credit_subscription_cancellations` (canonical
renewal-off history), and `credit_subscription_revocations` (canonical full-term
refund/dispute history). All join identity only through the existing funded term,
subscription and original order. Account export includes these rows; deletion and
restore tombstones sever the order identity and prevent further grants/analytics.
They retain at least seven years in financial history and nightly encrypted dumps
with 35-day snapshot rotation. Nonempty backup fixtures compare every row, catch up
the remaining funded months exactly once after restore, and assert revoked terms
and deleted learners cannot receive further grants. Issued ledger credits remain
non-expiring. River's minute/start sweep reconstructs due work from these tables;
queue timers and PostHog are never the recovery source.

E7-09 adds append-only `credit_subscription_lifecycle` (bound canonical provider
status, item period, cancellation flag, optional inbox reference and observation
sequence) and `credit_subscription_transitions` (idempotency request, provider
subscription, kind, effective date, pinned Pricing version/offer/plan and provider
price reference). Both link to the learner only through the original immutable
subscription/order. Account export includes them; deletion and restored deletion
tombstones sever identity at that order. Retain at least seven years, in nightly
encrypted financial dumps with 35-day snapshot rotation and PITR where available.
Backup fixtures seed cancellation/resumption transitions and compare complete
rows after restore, including dedupe/effective dates; replay never reissues funded
Credits. Redis wallet state and priority are disposable derived data. No card data,
raw notification bodies or learner content enter these tables or analytics.

E7-10 adds immutable `credit_reversals` (reversal key = `stripe:test:<provider refund/dispute id>`, order, optional subscription term `period_key`, real inbox event ID, kind in 'refund'/'chargeback', amount_minor, currency, reversed credits), `credit_refund_allocations` (per-source money and credit allocation: deducted vs non-spendable debt, optional compensating ledger entry), `credit_dispute_keys` (provider dispute id, status), append-only-by-policy `credit_debt_history` (learner/owner reference, reversal key, source grant entry, bucket, debt amount, active/resolved/waived status, goodwill audit reference) and immutable `credit_goodwill_audit` (SHA-256 actor hash, owner pseudonym, reason code, **private operator free-text `notes`**, affected debt ids, waived credits). The goodwill `notes` are private: never sent to analytics (the outbox carries a reason code only), classified private (not in the restore-drill anonymizer's reviewed-safe list, so they are replaced in anonymized restores). All tables retain at least seven years in financial backups with 35-day encrypted snapshot rotation and appear in backup fixtures and restore checks. Account export includes the learner's own reversals, allocations, dispute keys and debt history (not operator notes); account deletion nulls `learner_id` on debt history and entries and keeps only the pseudonymous `owner_reference` (`encode(sha256(convert_to(OLD.id::text,'UTF8')),'hex')`) via `prepare_credit_account_deletion()`. Immutable statement triggers refuse UPDATE/DELETE/TRUNCATE on reversal, allocation, dispute and audit tables; `prevent_credit_debt_deletion()` refuses deletion of debt history. No card numbers, customer tokens or raw payment provider payloads enter these tables.

| Postgres `course_creations` | Owned immutable confirmed outline/revision, quote/reservation IDs, durable stages and validated response; transient planner request includes learner clarifications only while queued or running and removes them at `enrolled` or `failed`; no lesson content | Nightly encrypted general dumps, 14 days; populated fixture restored and compared in full | Owner export; account cascade erasure and restore tombstones; financial usage stays separately anonymized for seven years / 35-day financial snapshots | [E2-02](../openspec/changes/create-confirmed-outline/design.md) |
| Postgres `courses`, `course_units`, `course_lesson_stubs`, `course_enrollments` | Owned Course and exact ordered Units/stubs/goals; first ready_to_generate, others locked; single enrollment | Nightly encrypted general dumps, 14 days; full-row fixture comparison and deletion replay | Owner export; account cascade erasure; Course soft-delete metadata, 30-day grace before hard deletion (removal UI and automated purge) | [E2-02](../openspec/changes/create-confirmed-outline/design.md), [E2-04](../openspec/changes/recover-generation-and-remove-courses/design.md) |
| Postgres `course_lesson_stubs.plan` | Immutable private Lesson plan written at Course creation. It contains the objective, key points, misconceptions, example hint and authored IDs of earlier prerequisite and review Lessons. The Lesson worker sends the current plan to the Engine. | Encrypted nightly Course backup with 14-day retention and full-row restore checks. Anonymized restore drills clear the plan. | Included in owner account export. Course hard deletion and account erasure cascade to the stub and its plan. Account deletion tombstones reapply erasure after restore. | [ADR 0027](adr/0027-course-planner-and-lesson-quality.md) |
| Postgres `courses.lesson_length` | Course lesson length `short`, `medium` (default) or `long`: 3, 5 or 8 Slides per generated Lesson. Seeded from the brief at Course creation and editable in Course settings; the change applies to Lessons not generated yet. The Lesson worker sends it to the Engine and `lesson_content` quotes for the Course price it. Not personal text: a closed three-value column. | Encrypted nightly Course backup with 14-day retention and full-row restore checks. Reviewed safe for anonymized restore drills (closed vocabulary). | Included in owner account export through the course row and Course payloads. Course hard deletion and account erasure cascade with the Course. Analytics `lesson_length_changed` (course id, from, to) and `lesson_estimate_shown` (course id, length, Credits, surface) carry closed enums and numbers only, never brief or lesson text. | [lesson-quality-pipeline](../openspec/changes/lesson-quality-pipeline/design.md) D6 and D7 |
| Postgres `course_enrollments.level_override`, `course_enrollments.last_active_at`, `learner_profiles.active_course_id` | Per-course level overrides, enrollment access timestamps and persisted active course selection; feeds effective AI context without mutating global profile | Nightly encrypted general dumps, 14 days; full-row fixture comparison and deletion replay | Owner export; account cascade erasure; level override reset to global | [E2-03](../openspec/changes/switch-courses-override-level/design.md) |

E3-01 stores `lesson_manifests` (owned Lesson UUID, content version, immutable
manifest object key, created timestamp) in encrypted nightly general Postgres
backups with 14-day rotation. Account export includes these references; direct
Learner and Lesson cascades erase them on account/course hard deletion. Existing
account deletion tombstones reapply erasure after restore. Course soft deletion
and revoked enrollment immediately deny manifest and document reads.

Manifest JSON and Motion HTML use immutable versioned `lessons/…` application
object keys; assets may load only from configured `LESSON_ASSET_ORIGIN`. They follow
the data-backup protected nightly asset-copy policy with key/version/SHA-256
manifests. The disposable RustFS backup fixture includes all four nonempty lesson
objects, a separately versioned protected copy and checksum manifest, and proves
recovery after current objects are lost, without generation. Postgres restore
compares complete metadata and replays deletion. Shared synthetic fixture bytes
contain no personal data and stay Git-backed; learner-linked content must be
purged within 30 days when no independent references remain under existing object
retention policy. This ticket adds no learner-specific asset generation.

Purged Courses: the daily `course_purge` job writes each hard-deleted Course's
private generated-lesson prefixes (`lessons/generated/<id>/`) to Postgres
`course_object_purges` (prefix, enqueued/purge-after/purged timestamps; no learner
identifiers) in the delete transaction, then deletes the objects after 15 days, a
prefix a live manifest still names is skipped, and a storage failure retries next run.
Published snapshots and deduplicated narration audio keep their own reference-counted
retention. The API sweep removes all versions and delete markers in a versioned application bucket; protected backup copies retain their separate expiry policy. The ledger is in the nightly general dump.

The player holds document replicas in account-scoped query memory only; E3-03
owns durable offline caching. Loading/failed/offline content never grants
completion; Take lesson test is only navigation. PostHog receives opaque IDs and
fixed error codes, never HTML, captions, titles, notes, URLs or answer keys. No new
AI behavior or provider calls are introduced.

E3-03 adds disposable per-account Cache API lesson bundles (manifest version,
SHA-256 document/asset checksums, HTML, assets), capped at five lessons and 40 MiB
per account, 8 MiB per lesson. One complete response is published after validation;
failed replacements preserve the prior version. Logout, account changes and account
deletion clear bundles and invalidate in-flight writes. Minimal offline identity
(UUID and consent, bound by hash to the existing refresh credential) contains no
learner text or raw credentials and is removed with device state. Only public
application shell files enter the service worker cache. All device copies can be
evicted and are excluded from backups/export. Authoritative immutable server
objects and existing lesson metadata retain E3-01 backup/export/deletion policies;
restore fixtures assert byte-identical checksums. No new learner tables or AI calls.

E14-01 stores `slide_narrations` (owned Lesson UUID, slide id, narration text copied from
the stored manifest, `pending|ready|failed|disabled` status, failure code, content
hash, resolved voice id, model id and settings fingerprint, object keys, characters,
bytes, duration, reservation id) in the encrypted nightly general Postgres dump with
14-day rotation, so text and status survive a restore (the backup fixture compares the
restored rows). Account export lists the table; Lesson/Course/account cascades erase the
rows. Audio and alignment are immutable hash-keyed objects under the application bucket
`lessons/narration/v1/…` with the existing object versioning and protected asset-copy
policy; identical text/voice/model/settings reuse one object across Lessons and Learners
at zero charge. `narration.UnsharedObjectKeys` lists objects referenced only by the
Lessons being deleted; those are removed within 30 days of Course or account deletion,
while keys still referenced by any other Lesson stay. Narration text is never sent to
PostHog or logs: `narration_generated`, `narration_cache_hit`, `narration_failed`
(fixed error code), `narration_played` (ids and duration) and `$ai_generation`
(`feature=narration`, character count) carry ids and counts only. Device copies of audio
are in-memory object URLs and disposable. The deterministic mock is the default;
`NARRATION_ENABLED` defaults off. With live synthesis on, the monthly ElevenLabs character budget (`NARRATION_MONTHLY_CHAR_LIMIT`, ADR 0015) uses the append-only `narration_budget_ledger` (timestamp, signed character count, UUID and optional adjustment UUID; no learner ID, text or asset reference). Historical assets and completed regenerations are backfilled at migration; uncertain calls stay conservatively counted. The ledger is included in encrypted database backups, has no learner-specific export or erasure, and is independent of asset retention, and emits `narration_budget_exhausted` (counts only) when live calls stop. E14-04 adds the ElevenLabs adapter with no new persisted data:
it runs only when `ELEVENLABS_API_KEY` (secret store/env only) AND `NARRATION_LIVE_ENABLED=true`
are set, sends the normalized narration text to the vendor for synthesis only, and stores nothing
extra. Vendor errors, logs and events carry fixed codes (`rate_limited`, `engine_unavailable`,
`timeout`), never keys, vendor bodies or text. Existing narration asset backup policy applies.

E14-02 adds `narration_assets` (content hash primary key, text hash linking retained settings
versions of the same normalized text, voice id, model id, settings fingerprint, audio and
alignment object keys, characters, bytes, duration, `ready|missing` state, trigger-maintained
`ref_count` and `unreferenced_at`) and `narration_regenerations` (content hash, `requested|
completed|failed`, fixed failure code, characters, timestamps). Neither table holds narration
text or a Learner id: Learners reach an asset only through `slide_narrations`, so export lists
`slide_narrations` (with its content hash and object keys) and the asset rows are classified
`unlinked_deleted_after_last_reference_and_retention`. Both tables are in the encrypted nightly
general Postgres dump (14-day rotation); the backup fixture restores hashes, object keys and
reference counts and checks the restored trigger still counts. Deleting a Lesson, Course or
account removes only that Learner's references. A versioned asset and its two objects are
deleted only after its last reference ends **and** the owner retention period elapses
(`NARRATION_RETENTION_DAYS`, default 30); the worker purges daily and the bucket's object
versioning keeps non-current versions under the existing protected-copy policy. A missing
object is recovered at zero charge by restoring the latest retained bucket version, by
repointing to a retained prior settings version of the same text, or by a tracked operator
regeneration at the original hash. Content hashes and fixed codes only reach analytics
(`narration_cache_hit`, `narration_generated`, `narration_failed`); learner text never does.

CF-02 records the actual provider and timing source on each narration asset. The new
`lessons/narration/v2/…` MP3/WAV and alignment objects share the existing versioned
protected-copy policy. Legacy keys and reference counts still restore. The append-only
`openrouter_narration_budget_ledger` stores a timestamp, USD nanodollars, a reservation
UUID and optional adjustment UUID in the encrypted Postgres backup. It carries no Learner,
Lesson, text or asset identifier. Usage is account-level and survives asset erasure.
Quote policies keep approved endpoint rates and immutable snapshot history in the existing
Pricing backup and audit records. Consent-aware narration events carry bounded route
identifiers and cost counts. No narration text or audio leaves in telemetry.

E14-03 adds synchronized narration clocking, offline audio preloading, and player preference persistence:
- **Disposable Client Cache**: Preloaded audio and alignment assets are retained in the browser's Cache API under cache name `duolify-narration-v1`. This client cache is disposable, enables offline restart and slide narration playback, is purged on lesson completion or explicit eviction (`clearLessonCache`), and is never backed up to servers.
- **Per-Device Preferences**: Player preferences (`rate` within allowed speeds 0.75/1/1.25/1.5, `muted` boolean, `captions` boolean) persist per-device in `localStorage` under `duolify.player-preferences`. These store non-identifying player settings without learner PII, private text, or credentials.
- **Authoritative Assets & Backup**: No new Postgres tables or database columns are introduced. Authoritative audio and alignment objects remain in versioned object storage (`lessons/narration/v1/...`) linked via `slide_narrations` and `narration_assets` with existing 14-day general database dump rotation and 30-day retention cascades.
- **Analytics Telemetry**: Adds `narration_muted` (`muted` boolean), `narration_speed_changed` (`speed` numeric), and `captions_toggled` (`captions` boolean) to the client catalogue and API allowlist. Events carry standard UUID and context properties (`lesson_id`, `slide_id`), exclude all transcript text and slide explanations, and respect telemetry opt-out.

E10-06 live promotion: `evals/promotion/live-report.json` is the committed live eval report a
deployed engine embeds at build time as promotion evidence. It is Git-backed (history is the
backup), holds only synthetic golden-set case ids, scores, served models, cost and short output
excerpts of retried cases, and never learner data or credentials. No database table or object
is added.

E10-02: Score each AI task with critical checks. Versioned golden-set revisions
are maintained on Hugging Face (or Git-pinned in `evals/fixtures/golden.sample.jsonl`
for offline runs). Evaluation reports (JSON and Markdown) are written to
`evals/reports/` and retained for 90 days as CI artifacts. Reports record per-task
deterministic and judge scores, per-task thresholds, critical check outcomes, dataset
name, dataset revision, prompt revision, and model route mappings. Reports and analytics
strictly exclude any learner personal text or prompt/completion bodies. The operational
analytics event `eval_run_completed` emits only task name, score, threshold, passed flag, dataset revision, dataset source, provider, status, and budget
under the reserved system UUID `00000000-0000-4000-8000-000000000011` with opt-out
enforcement. No new database tables or personal learner data stores are created.

| Postgres `eval_alert_configs`, `eval_alert_events`, `eval_operational_aggregates` | Threshold configurations, deduplicated operational alert event history, and daily aggregate counters per AI task (total, fallback, error, tokens, latency, cost, revenue); no prompts, completions or learner text | Included in nightly encrypted database dumps, 14 days retention; backup fixtures seed and compare operational records | Retained for operational history; not learner-linked; account deletion leaves aggregate counters unaffected | [E10-05 change](../openspec/changes/expose-reliability-and-ai-cost-dashboards/specs/ai-reliability/spec.md) |
| Postgres `eval_reports` | Evaluation run reports (task, dataset revision, prompt revision, model, score, threshold, passed flag, structured metrics details); strictly no personal or prompt text | Included in nightly encrypted database dumps, 14 days general retention; live rows expire after 90 days (`expires_at` column) | Live rows retained for 90 days per eval artifact retention policy; not learner-linked; account deletion leaves eval reports unaffected | [E10-05 change](../openspec/changes/expose-reliability-and-ai-cost-dashboards/specs/ai-reliability/spec.md) |

E10-05: Expose reliability and AI cost dashboards. Introduces `eval_alert_configs` (alert thresholds and windows), `eval_alert_events` (deduplicated operational alert history), `eval_reports` (golden-set evaluation runs with 90-day retention), and `eval_operational_aggregates` (daily rollup counters for total calls, fallback calls, error calls, latency, tokens, cost nanos, and credit revenue cents). Dashboards and alerts are derived purely from operational aggregations, pricing catalogue prices, and evaluation reports. Neither prompts, completions, nor learner-submitted text are stored in these tables or exposed via endpoints. Operational recording and server-side counter increments continue independently even if PostHog analytics is down or if the learner opted out of analytics.

All `/v1/eval/` reads require a live account session, a `pricing_admin_grants` grant, and authentication within the last 15 minutes, using the same policy as pricing administration. `POST /v1/eval/reports` instead requires `Authorization: Bearer <EVAL_REPORT_SERVICE_TOKEN>` from a trusted eval service. Configure that secret independently of account credentials; ingest is disabled when it is unset. The API compares tokens in constant time, caps report bodies at 1 MiB (HTTP 413 on overflow), and logs internal errors while returning only `internal server error` for HTTP 500. The service token grants no dashboard access and is never stored in reports or analytics. Backup, report retention, PostHog schemas, and model eval/fallback behavior remain unchanged.

# E17-03 private Characters and Course Casts

`characters` stores private ownership/current version and a soft deletion date;
`character_versions` stores immutable, closed v1 JSON specs; `character_screenings`
stores only verdict/reason/policy/attempt time (never rejected text or SVG);
`course_casts` stores an owned Course's free selection; `lesson_cast_snapshots`
stores independent immutable approved payloads, so library deletion cannot rewrite
history. All are included in encrypted nightly Postgres dumps with 14-day roll-off,
account export and cascading account erasure. Restore replays existing durable
account deletion tombstones before serving. The backup fixture compares all five
tables and verifies deletion cascades.

Soft-deleted private Characters/versions and screening metadata purge within 30
days, hourly and before nightly dumps. Independent historical Cast payloads last
with their Course; deletion of a Course/account cascades them. Future E15 publishes
independent allowlisted snapshots under its retention policy. No per-learner SVG or
S3 asset is created by free edits: trusted `original-v1` rigs are bundled versioned
release artifacts and retained with the application. Existing optional asset
backup/checksum checks remain unchanged. Redis and PostHog/device state are derived.
No financial records, raw prompts, price or `character_create` spend are added.
E12-07: Verify external mappings and catalogue economics. Introduces `pricing_verification_evidence` table recording immutable verification snapshots of Stripe price mappings, App Store/Google Play store identifiers, official AI provider model rates, and catalogue margin calculations for verified pricing versions. Contains strictly no learner text, prompt text, or provider API credentials. Retained for at least seven (7) years in the primary Postgres store under financial record policy; covered by nightly encrypted dumps; guarded by an immutable SQL trigger against UPDATE or DELETE.


E17-04: `character_create_jobs` contains learner-scoped idempotency keys,
operation/state, pinned quote and opaque reservation references, transient prompt
payloads, accepted legacy Character results, and validated v2 selector drafts.
V2 prompt jobs store their draft with settlement, while the free selector
validates and screens the chosen document when saving a Character version.
Private data is exportable;
account deletion cascades jobs and linked screenings, erasure tombstones replay
before serving restore. Character deletion purges its job payloads within 30 days;
independent Lesson snapshots survive under their own policy. Prompts expire at
terminal state or within 24 hours, including abandoned jobs, with a pre-backup
purge; screening verdicts expire after 30 days. Jobs/versions/verdicts enter nightly
encrypted 14-day Postgres dumps and existing original rig assets remain Git-backed
or protected versioned objects. Ledger/quote links retain opaque financial history
for seven years; no raw prompt enters financial, Course or publication records.
Focused restore tests replay terminal jobs without mapping/spend and compare
current immutable versions, dedupe keys and released reservations.

# E2-05 authored shared example

`services/api/internal/courses/demo/sky-v1.json` is an immutable Git-authored public
outline and Motion HTML bundle, keyed as `lessons/shared-demo/sky-v1/bundle.json` in
versioned object storage. It contains no learner data. The API embeds the same
bytes and has no database, wallet, enrollment or engine dependency. The protected
RustFS asset-copy fixture includes the bundle, version ID and SHA-256, loses the
current object and restores byte-identical content solely from the protected copy.
Rebuild from the same Git revision to restore embedded serving. New content uses
a new key/version; account deletion does not remove public authored content.
No learner-linked table is introduced, so `accounts/privacy.go` policies and
database backup fixtures are unchanged. Brief/session and outline drafts keep
their existing export/erasure/retention boundaries; the demo does not copy them.
Quote consent stays disposable and is invalidated on demo entry. Live pricing
and catalogue activation remain gated by E12-08; no effort Credit rewards exist.


E10-04 / issue #160 defect 5: `evals/pinned-datasets.toml` stores reviewed
(dataset, immutable revision, SHA-256) integrity metadata in Git, embedded in the
eval binary. Fixture-only identities remain separate from future E10-01 production
pins. Hugging Face revisions and protected versioned RustFS/S3 mirror objects
retain their existing backup policy and immutable keys. Mirror headers/sidecars
are required transport integrity metadata; repository pins are the trust source.
Disposable `evals/.cache` bytes and sidecars must both match the pin; missing
sidecars are rejected and never generated from existing cache bytes. Recovery
removes incomplete cache files and refetches verified source bytes; restored
mirror/cache data receives the same verification before evaluation. No learner
content, credentials or new database state is added. Eval JSON/Markdown reports
include `dataset_verified` under the existing 90-day artifact retention policy;
legacy/custom/offline inputs are unverified and excluded from live promotion.
Remote integrity failures produce no passing report. Existing content-free
`eval_run_completed` analytics and account export/deletion policies are unchanged.

### E3 review: playback ownership and containment

The composite playback-event key replaces the previous global primary key by
constraint migration without deleting rows. Export, cascade deletion, deletion
tombstones, and encrypted backup retention remain attached to the learner.
Sync responses contain only keys from the authenticated learner's request, with
separate `acked_keys` and `rejected_keys`; invalid events never change progress.
Device download indexes and prepared dynamic HTML are account-scoped and cleared
on logout. Home uses saved indexes only after network failures, never HTTP
errors. Prepared dynamic HTML has no permitted network origin. Bulk-download
cache bounds reset after every attempt; device caches remain disposable.

### E5-01 completion XP and daily goals

Postgres `gamification_config` stores versioned award amounts and allowed/default goals, with no learner data. `xp_events` is immutable for the account lifetime and unique per learner/lesson; it retains original completion UUID/time, lesson/course UUIDs, awarded amount, perfect flag, config version, IANA timezone and local date. Lesson/course deletion preserves this event source for reconstructing total/daily/weekly XP. `daily_goal_achievements` retains one immutable goal crossing per learner/local date; the current preference remains `learner_profiles.daily_xp`.

Postgres `streak_days` (one row per learner and local date, first XP event id), `streak_state` (current/longest days, last active date, `decided_through` horizon) and `streak_breaks` (one marker per first missed local date and its previous length) project the streak from `xp_events` and carry no learner text. They are included in nightly dumps and the account export and cascade-delete with the learner. The projection is rebuildable from `xp_events`; the rollover worker rebuilds a lost projection silently (no analytics) and never moves `decided_through` backwards after a time zone change. `streak_state.next_rollover_at` (timestamptz, derived) is the instant the learner's local clock reads `decided_through` + 2 days; triggers recompute it when `decided_through` or the profile time zone changes, `-infinity` (the default) means due and `infinity` means never due, and the rollover worker reads only rows where it has passed (index `streak_state_next_rollover`). Streaks never grant Credits. Redis is not used for streaks.

Streak freezes (E5-03): `gamification_config` adds `freeze_milestone_days` and `freeze_cap` (no learner data). `streak_freeze_inventory` (learner, `held`), `streak_freeze_milestones` (one row per learner, kind, milestone and run start with reach date and a `granted` flag; `granted=false` records a cap overflow) and `streak_day_protections` (one row per learner and protected local date with source, remaining count and preserved streak length) carry no learner text. They enter nightly dumps and the account export and cascade-delete with the learner. After a restore the rollover worker recomputes milestones and protections silently from `xp_events` (inventory derives from the rows). Freezes are never bought or activated manually and never grant Credits. Analytics `streak_freeze_earned` and `streak_freeze_used` send only UUIDs, dates and numbers through the consent gate.

All three tables enter nightly encrypted Postgres dumps (14-day general retention). Synthetic fixtures seed XP/goal markers and compare complete restored rows. XP and achievement rows export in the authenticated account export, cascade on account deletion, and follow external deletion-ledger replay before serving a restored snapshot. Redis and PostHog remain disposable derived data. Analytics sends only UUIDs, numeric awards/goals, dates, config version and a perfect boolean through the central fail-closed consent gate; no summary, question, answer or profile text. XP and daily goals never grant Credits. No AI/model change.

### E5-06 paid learning analytics and history exports

No new persistent database tables are added. Learning analytics and exports are derived dynamically on demand from durable source tables (`xp_events`, `lesson_completion_summaries`, `daily_goal_achievements`, `streak_state`, `streak_days`, `streak_day_protections`, `streak_freeze_inventory`, `courses`), all covered by nightly encrypted Postgres dumps (14-day general retention). Exports are JSON only and stream row by row (32 KiB buffer, 50,000 rows per list, a longer list is cut and flagged `<list>_truncated`; a failure after the first byte aborts the response so a cut file never parses as complete) over TLS with `Content-Disposition: attachment` and `Cache-Control: no-store` headers without server file retention or disk storage. Access needs the exact benefit (`Learning history export`, `Advanced learning analytics`, `Custom learning analytics exports`) on the active, unrevoked funded term (version-aware, E7 past-due grace honoured); plan ids/names grant nothing. Entitlements are read from `credit_subscription_terms`, `credit_subscriptions`, and `credit_subscription_revocations`. Every query filters `xp_events.learner_id` by the authenticated learner; course titles are joined only for the learner's own or enrolled courses, so XP on deleted or no-longer-visible courses stays counted under a generic title and no other learner's course content is read. Analytics emissions (`ui_control_activated` with `control_id=export_history|export_analytics`, `ui_screen_viewed` with `screen_id=learning_analytics`) strictly exclude learner text and observed central opt-out consent.

### E6-01 public usernames

Postgres `learner_usernames` maps each learner to one public username (display case kept; `canonical` is the unique NFKC-lowercase form, enforced by a unique index). `learner_social_settings` holds `discoverable`, `request_policy` and `show_streak_to_friends` (E6-02 adds the settings API and UI). `username_holds` reserves a released canonical name for `username_config.hold_days` (30) and stores only a SHA-256 of the previous owner, so a deleted account keeps no learner link. `username_config` holds the reserved and profanity lists and contains no learner data. All four tables enter the nightly encrypted Postgres dumps (14-day general retention); the restore fixture compares complete restored rows, checks that a restored active hold survives and that the canonical unique index still refuses a case duplicate. `learner_usernames` and `learner_social_settings` export with the account and cascade on deletion (live and deletion-ledger replay); a trigger then writes the 30-day hold, so the name cannot be claimed by another learner until `held_until` passes. Public reads return only username, display name, avatar initial and a privacy-permitted streak; email, profile, notes and goals are never selected. PostHog `username_set` carries only `username_length`; `username_rejected` carries only a `reason_code`. No usernames or display names are sent. No AI behavior, secrets or engine/proto change.

### E6-02 rename, search and privacy controls

A rename updates `learner_usernames.username` and `changed_at` (the 30-day cooldown anchor); the existing trigger writes the old canonical name into `username_holds` (SHA-256 of the previous owner, 30 days), so the previous owner may reclaim it and nobody else can. In-flight references use the learner ID and never the name. `learner_social_settings` (`discoverable`, `request_policy`, `show_streak_to_friends`) is now editable. `username_config` gains the limits `rename_cooldown_days`, `search_max_results`, `search_per_minute` and `name_attempts_per_hour` (no learner data). `social_rate_limits(learner_id, bucket, window_start, count)` holds fixed-window counters for searches and claim/rename attempts; it is disposable (a window lasts at most one hour), cascades with the learner, is classified `erased_ephemeral_1_hour` and is not exported. Search reads usernames and display names only for the projection (username, display name, avatar initial); the query text is never stored or logged.

All changed tables enter nightly encrypted Postgres dumps (14-day general retention). The backup fixture renames a learner, sets non-default privacy and a rate-limit row, and compares complete restored rows; it also checks the rename hold keeps its previous-owner hash, `changed_at` survives and the canonical unique index still refuses a duplicate. Account export includes `learner_usernames` and `learner_social_settings`; account erasure (live and tombstone replay) cascades both and `social_rate_limits`, while both released names stay held 30 days without a learner link (integration test `TestRenameHoldsPrivacyAndLimitsFollowAccountErasure`). PostHog receives only `username_changed` (`username_length`), `username_searched` (`query_length`, `result_count`) and `privacy_setting_changed` (`setting`, `value` enums) through the fail-closed consent gate, keyed by learner UUID; never usernames, display names or search text.

### E6-03 friend requests and friendships

Postgres `friend_requests` (one row per ordered sender→recipient pair: `status` pending/accepted/declined, `method` username/invite_link, timestamps), `friendships` (canonical ordered pair `learner_low < learner_high`, unique id, `created_at`) and `friend_links` (SHA-256 `token_hash` only, `expires_at`, `revoked_at`; the token is shown once and never stored) are new learner-linked tables; all three cascade from `learners`. `username_config` gains the limits `friend_pending_max` (20), `friend_sends_per_day` (50), `friend_max` (500), `friend_decline_cooldown_days` (7), `friend_link_valid_days` (30) and `friend_link_per_hour` (60); `social_rate_limits` gains the buckets `friend_send` (24 h window) and `friend_link` (1 h window). Friend and request views return only username, display name, avatar initial and a privacy-permitted streak; email, profile, notes, chat and goals are never selected, and a declined request is never shown to its sender.

All three tables enter nightly encrypted Postgres dumps (14-day general retention). The backup fixture adds a second learner with an accepted and a declined request, a friendship and a link hash, compares complete restored rows, and checks the canonical pair check refuses a reversed duplicate. Account export includes the learner's `friendships`, `friend_requests` (with the other party's public username only) and `friend_links` metadata (no hash). Account erasure (live and tombstone replay) cascades all three, so former friends simply see the friendship disappear (integration test `TestViewsExposeOnlyPublicFieldsAndErasureRemovesRows`); classified `erased` / `erased_hash_only`. PostHog receives `friend_request_sent` (`method` enum), `friend_request_accepted`, `friend_request_declined` and `friend_removed` through the fail-closed consent gate, keyed by learner UUID; never usernames, tokens or request IDs. No AI behavior, secrets or engine/proto change.


### E6-04 blocks and course-invite setting

Postgres `learner_blocks` (`blocker_id`, `blocked_id`, `created_at`; primary key on the ordered pair, `blocker_id <> blocked_id`) is a new learner-linked table; both foreign keys cascade from `learners`. `username_config` gains the limit `block_max` (500). `learner_social_settings` gains `course_invites_from` (`friends|everyone|nobody`, default `friends`). A block is written in one transaction with the end of the friendship, the pair's `friend_requests` and any registered on-block cleanup (E15 invites), so the app never holds a friendship or pending request across a block. Blocks are read only to hide a pair from each other (search, profile, friend link) and to refuse requests and invites; the blocked learner is never shown the block and gets no event.

`learner_blocks` enters nightly encrypted Postgres dumps (14-day general retention). The backup fixture adds a block with a fixed date and a non-default `course_invites_from`, compares the restored rows and checks the self-block constraint. Account export lists the learner's own blocks by blocked username and date only (never blocks placed against them). Account erasure (live and tombstone replay) deletes blocks the learner placed **and** blocks placed against them: no opaque hash of the erased learner is retained (the product spec only permits it), because a new account gets a new UUID that such a hash could never match, so keeping it would retain data for no protection (integration test `TestBlocksFollowAccountErasureInBothDirections`); classified `erased`. PostHog receives `learner_blocked` (`was_friend` boolean) and `privacy_setting_changed` with `setting=course_invites_from` through the fail-closed consent gate, keyed by learner UUID; never usernames, display names or the blocked learner's identifier. There is no unblock event.

### E13-06 approved identity and optional feedback settings

Approved brand assets (SVG mark, wordmark, web favicon, manifest, and Tauri application icons) are Git-backed source assets versioned in the repository. Optional feedback preferences (`ui_sounds` boolean, `haptics` enum `system|on|off`) reuse existing PostgreSQL `learner_profiles` persistence (E1) without new tables or schema changes. These settings are included in nightly encrypted general PostgreSQL dumps (14-day retention), exported with learner profile data, and deleted on account erasure. No audio assets are shipped in v1; sound cues remain silent no-ops with zero network fetch. Telemetry emits only allowlisted `ui_control_activated` with `surface=settings` and `control_id=ui_sounds|haptics` under learner consent; no private learner text or repeated cues are emitted.

# E17-05 pinned Course Casts in generated Lessons

Each Lesson generation job pins its effective Cast in `lesson_cast_snapshots`
(`lesson_key` = the `lesson_generations` id) inside the job-start transaction:
role, stable speaker key, full validated spec, schema/rig/voice-config versions
and the effective default fallback. Worker retries and Retry variants read that
row; later edits, deletions or selections affect only new jobs. The generated
Lesson records `cast_key` in `generated_lessons.manifest`, and
`lesson_slides.segments` stores bounded plain-text dialogue (pinned speaker key,
label, text, one of five expressions, times) per Slide. No new table: the
existing learner policies, nightly encrypted 14-day dumps, account export,
cascading erasure and 30-day purge of unshared snapshots after Course/account
deletion apply. Pending jobs restore with the same snapshot and reservation. The
backup fixture seeds a pinned pending job and Slide segments. Referenced Motion
HTML/rig objects keep the existing versioning, protected copies and
key-version-checksum manifests (no per-learner SVG is created). PostHog events
(`lesson_cast_applied`, `character_rendered`, `character_render_fallback`) carry
ids, counts and enums only; PostHog and device caches are disposable derived
state, never the recovery source.

E17-06 reactions introduce no new table, column or answer store. The
deterministic `reaction` (trigger, expression, approved copy; no learner text)
is part of the existing `lesson_test_answer_operations.response_payload`, so it
shares that table's nightly encrypted 14-day dump, restore comparison and
learner-cascade deletion; restored attempts, scores and Retry queues are
unchanged and rows written before E17-06 simply lack the field (the client then
shows the neutral expression). `character_reaction_shown` carries speaker key,
expression, trigger enum and `fallback_used` only; PostHog and device caches
stay disposable.

E17-07 Tutor chat personas add six nullable columns to the existing
`tutor_turns` table (migration `20261113121701`): `speaker_key`, `character_id`,
`character_version`, `cast_source`, `cast_version` and `persona_fallback`. They
hold ids, versions and bounded enums only (no persona, name, bio or message
text), have no foreign key (built-in Characters have no row and a pin must not
keep a private Character alive), are written before the Engine is called, and
follow the table's existing nightly encrypted 14-day dump, full-row restore
comparison and learner erasure. Deleting a thread, tombstoning a turn that
delivered nothing and re-applying thread-deletion tombstones after a restore
clear the six columns together with the message references; account deletion
removes the turn rows within 30 days. Historical names are read from the
immutable `character_versions` row (or the built-in), so later edits never
rename history and a purged Character shows a generic label. `tutor_character_selected`
(client) and `tutor_character_fallback` (API) carry enums, a speaker key and a
version only; PostHog and device caches stay disposable.

### E6-06 shared friend streaks

Postgres `friend_streaks` (one row per friendship pair: current/longest days, run number, last settled local date of each friend, run start dates), `friend_streak_days` (one row per settled shared day: both friends' own local dates, run, outcome extended/protected/broken, length; the primary key is the idempotent pair-day key) and `friend_streak_milestones` (primary key pair, run, milestone days). All three reference `friendships(learner_low, learner_high)` with `ON DELETE CASCADE`, so removing a friend, blocking, and deleting either account (which cascades the friendship) delete the pair state in the same transaction; the surviving friend sees no streak and none of the erased learner's data. `gamification_config` gains `friend_streak_milestone_days` (default 7; no learner data). Milestone freezes reuse `streak_freeze_milestones` (`kind='friend_streak'`) and the single `streak_freeze_inventory`; no credits are written. Pair state is derived from `streak_days`, `streak_day_protections` and `streak_state` and holds only UUIDs, counts and dates.

All three tables enter nightly encrypted Postgres dumps (14-day general retention). The backup fixture adds a two-day run with its milestone key, compares the restored rows and checks the pair-day key refuses a second settlement. Privacy policy marks them `erased`; account export lists the learner's own days (own local date, outcome, length), milestones and per-friend counts by username. Analytics `friend_streak_started|extended|broken` and `streak_freeze_earned(reason=friend_streak)` carry UUIDs, dates, counts and the `reason` enum only.

### E6-07 nudges and social cleanup

Postgres `friend_nudges`: one row per nudge, which is both the sender's pair-day quota and the recipient's in-app inbox entry (sender and recipient UUIDs, sender-local date, `operation_key` UUID, `delivered` flag, `read_at`, `created_at`). Unique `(sender_id, operation_key)` makes a retry a replay and unique `(sender_id, recipient_id, sender_local_date)` allows one nudge per pair and sender day. A recipient who hides their streak from friends gets `delivered=false`, shown to nobody. Delivery is in-app only (ADR 0012); no push token or provider data is stored. Both learner references cascade on account deletion, `removeFriendshipTx` (remove and block) deletes the pair's rows, and rows older than `username_config.nudge_retention_days` (default 14, database-checked to 2-14 so no row outlives the 14-day dump window) are deleted when nudges are sent or listed. `nudge_sends_per_day` (default 20) caps a sender through `social_rate_limits`.

Rows enter the nightly encrypted dump with the other social tables; the backup fixture compares the restored row and checks both unique keys, and restore replay of a deletion tombstone removes them with the learner and keeps the 30-day username hold. Privacy policy `friend_nudges: erased_retention_14_days`; the account export lists direction, sender-local date, time, read time (recipient only) and the other learner's username, never suppressed rows a recipient never saw. Analytics `friend_nudge_sent` carries the nudge UUID and sender-local date only.

### E12-10 activate approved setup and outline-chat prices

Ticket E12-10 introduces interim ADR 0012 design chat pricing (`setup_chat=0`, `course_brief_chat=0`, `outline_chat_change=5`) and an immutable decision gate recorded in `pricing_versions.config.design_chat_decision` (`"interim_adr_0012" | "owner_approved"`):
- No new database table: stored within immutable `pricing_versions` JSON config and audited via `pricing_drafts`, `pricing_audit`, and `pricing_activation_events`.
- Retained for at least seven (7) years under existing financial catalogue retention policy; covered by nightly encrypted dumps.
- Server-side gate fails closed: outside `DUOLIFY_ENV` development/test, approving/activating/quoting a version containing design chat actions is rejected unless `design_chat_decision` is `owner_approved` and approval was submitted by the `PRICING_OWNER_ID` admin.
- Custom-format dump and restore verification (`TestActivateDesignChatPricesIntegration`) asserts that restored databases resolve the exact same active version and action flags.
- Forward rollback restores catalogue actions without design chat keys and disables only those actions; manual outline editing and Apply/Discard/Undo remain free.

E12-09 adds the separate Git-backed `usd-design-chat-owner-approved-2026-11-16`
candidate. Its existing immutable config JSON records `owner_approved` plus
`design_chat_policy` (platform-paid clarification, valid-delivery settlement even
if discarded, release before delivery, and free manual edits/Apply/Discard/Undo).
The standard draft/owner-approval flow persists this metadata with the version;
there is no automatic approved seed or live activation. No new tables or learner
fields are introduced, and account export/deletion policies stay the same.
Existing encrypted nightly financial dumps retain the policy, reviewer audit and
activation history for at least seven years in the live history, with snapshots
rotating after 35 days. `TestActivateDesignChatPricesIntegration` verifies the
owner-approved config and complete draft/reviewer, audit and activation records
survive custom-format dump/restore. The separate `outline_replan=55` terms and
historical quote-version references remain intact across forward rollback.
- Analytics events (`pricing_version_approved`, `pricing_version_activated`, `pricing_version_rolled_back`) contain strictly canonical metadata and actor IDs; operator reasons and chat text are excluded.

E11-03 adds no tables. Backup objects now have two retention classes in the isolated,
age-encrypted backup bucket: `<date>/schema-<n>.dump.age` (general, 14 days) and
`financial/<date>/schema-<n>.dump.age` (identical ciphertext, 35 days), expired by the separate
`backup-expire` job; live seven-year financial history in Postgres and the
`account-deletions/v1/` ledger are never expired. The application bucket is versioned; overwritten
Slides/assets are restored or regenerated as a new tracked version under the same key (metadata
`duolify-recovery-job`/`-kind`/`-source-version`), keeping references valid. Focused checks:
`TestExpireOldFixtureDumpsAndRestoreOverwrittenObject` and the RustFS integration tests in
`internal/backup`. Analytics reuse `backup_failed` (size, duration, ok only). Production keys are
owner-provided; storage is Cloudflare R2 and compute Hetzner (ADR 0015). See [backup tooling](../infra/backup/README.md).

E11-05 adds no tables or persisted data. Automated restore drills decrypt dumps only in memory and
restore them into a disposable Postgres that is destroyed afterwards. The restored copy is anonymized
first: sessions, refresh tokens, email codes, rate limits, OAuth attempts and webhook payloads are
purged; display names, usernames, emails, provider subjects, profile goals, course/lesson/note/tutor
content and generated lesson payloads are replaced (`internal/backup/anonymize.go`). Every new text,
jsonb or array column must be classified there (redacted, purged or reviewed safe) or the drill fails.
Deletion tombstones are replayed read-only from the `account-deletions/v1/` ledger. Redis rankings are
disposable and rebuilt from Postgres. Analytics reuse `restore_drill_completed` (`ok`, `duration_ms`,
`source` api) and `backup_failed`, with no keys, errors or rows. Focused checks:
`TestRestoreDrillRestoresSyntheticDumpAndFailsInjectedCorruption` and the `TestDrill*`/`TestAnonymizer*`
integration tests in `internal/backup`.

### E15-01 publication drafts and screening

Postgres `publication_drafts` (immutable numbered snapshot of Course content, SHA-256 hash, scanner findings, verdict) and `publication_screenings` (verdict, closed reason codes, attempt count, USD nanos; no text) are new learner-linked tables; both foreign keys cascade from `learners` and `courses`. A snapshot holds only allowlisted Course content (outline, generated Motion HTML Slides, narration text, Lesson test questions, private Retry pool). It never holds the profile, Quick notes, Bookmarks, Tutor chat, test answers, progress or Course instructions, and narration audio is excluded (ADR 0012; superseded by the E15-12 narration reuse section below). Findings store a kind and a `lesson N · slide M` position, never the matched text. A trigger blocks any change to the snapshot, hash, number, findings or owner.

Both tables enter nightly encrypted Postgres dumps and the versioned bucket. Screening rows are deleted after one year (`PurgeExpiredBriefs` before each dump, and an hourly API purge). Account deletion erases both tables; export lists drafts by number, date and verdict and screenings by verdict and codes only. The backup fixture seeds a draft and a screening, compares restored rows and checks the restored draft stays immutable.

The engine receives only a bounded sample (at most 12 Lessons, 60000 input tokens) per call and keeps nothing. PostHog gets `course_screening_completed` (verdict, sampled count, finding count, fallback flag) and `$ai_generation` (`feature=course_screen`); never Course text. `course_published` stays unused until visibility is live.

### E15-03 pinned course copies

Postgres `course_copies` (copy course id, learner id, source course id, `publication_drafts` id, published version number, SHA-256 content hash, `source` link/invite/marketplace, `created_at`) is a new learner-linked table. `learner_id` and `copy_course_id` cascade, so account deletion erases it; `source_course_id` and `draft_id` are `ON DELETE SET NULL`, so deleting the owner's Course, draft or account never removes a copy (version and hash stay). At most one row per learner and source Course (partial unique index). `courses.creation_id` is now nullable (a copy has no creation job) and `course_lesson_stubs.reused_from_snapshot` marks Lessons that arrived with the copy.

Enrolling copies the pinned snapshot's units, Lesson stubs, slides, test questions (with their answer keys, server-side only) and retry pools into the learner's own `course_units`, `course_lesson_stubs`, `generated_lessons`, `lesson_slides`, `lesson_questions` and `lesson_retry_pools` rows, so progress, tests, notes, chat and XP stay learner-specific and every copy resolves without the source Course. Player manifests and slide HTML for reused Lessons are immutable objects under `lessons/published/<draft id>/<unit>-<lesson>/` in the versioned bucket, shared by all copies of one version and written once; manifests carry slides and narration text only, never questions, answers or explanations. Objects are retained while any `lesson_manifests` row references them (30-day purge after the last copy is E15-11).

The table enters the nightly encrypted dump; the backup fixture restores a pin and checks its source, draft, version and hash, and checks an erased learner's copy is gone. Privacy export lists copies by id, version, source and date; policy `course_copies: erased`. PostHog gets `course_enrolled_published` (copy and source course UUIDs, `entry_point`, version) and `published_lesson_reused` (course and Lesson UUIDs, version): no token, username, title or Slide text, and nothing for opted-out learners. Daily enrollment limit and per-slide playback time come from `SHARING_MAX_ENROLLMENTS_PER_DAY` and `SHARING_COPY_SLIDE_MS`.

### E15-04 missing lessons generated in a pinned copy

A Lesson generated beyond the published snapshot reuses the private pipeline, so its content lives in the learner's own `generated_lessons`, `lesson_slides`, `lesson_questions`, `lesson_retry_pools` and `lesson_generations` rows keyed by the copy's Lesson stub: copy-local, in the nightly encrypted dump and the versioned asset copy, erased with the learner or the copy. The published snapshot, `course_copies.content_hash` and every other copy are never written.

Postgres `copy_generation_consents` (generation id, learner id, copy course id, Lesson id, quote id, Pricing config version, `consented_at`) records the explicit consent behind each generation. `generation_id`, `learner_id`, `copy_course_id` and `lesson_id` cascade, so account or copy deletion erases it; it holds no Lesson text. Reservation, settlement and ledger rows belong to the generating learner only (ADR 0012: no flow-back to the owner). The backup fixture restores a copy-local Lesson with its consent and the unchanged pin hash and checks an erased learner's consent is gone; privacy export lists consents by id, version and date, policy `copy_generation_consents: erased`. PostHog gets `published_lesson_generated_on_demand` (copy and Lesson UUIDs, version) next to the existing `lesson_generated` and `$ai_generation`: no title, Slide text or answer, and nothing for opted-out learners. The Engine keeps nothing; no new environment variable and no proto change.
E14-06 adds the Learner's narration voice. `learner_profiles.narration_voice` stores a logical
voice key from the approved voice config (`services/api/internal/narration/voices.json`; the
default voice plus test fixtures, ADR 0012), never a vendor voice id or a price. It is in the
nightly encrypted general Postgres dump, is listed in the profile export (`to_jsonb` of the
profile row), is erased with the account, and is withheld from the learner-context and
settings JSON. A voice change keeps the old voice: `slide_narrations` is keyed by lesson, slide
and `voice_key`, so each voice has its own row, content hash and object keys and the old asset
keeps its trigger-maintained reference (and so its retention) while the new voice plays. Replaying
a stored voice, or switching back to it, is free. The restore fixture compares the preference,
both voices' hashes and asset reference counts; deleting a Lesson, Course or account erases every
voice row and starts retention for assets that no other Lesson references. Quotes (`pricing_quotes`
and consent) keep their existing seven-year pseudonymous retention; they hold counts, a logical
voice key and the Pricing version, never narration text. A quote's voice-config hash is compared
on consent and is not stored. Analytics add no event: `narration_cache_hit` (free switch back),
`narration_muted` and `credits_upsell_shown` (only for plans without "No upsell banners") carry ids,
counts and fixed codes only. Entitlements are read from verified Postgres subscription terms.

E17-08 narrates pinned-Cast dialogue through the same E14 pipeline. Migration
`20261115101701_character_narration_segments` adds to `slide_narrations` (no new table, so the
existing erasure, export and nightly encrypted 14-day Postgres dump policy applies): `speaker_key`
(bounded key from the job-pinned Cast), `segment_slide_id` (parent Slide), `segment_index`
(Speaker order), `actual_voice_key` (the logical voice actually used), `voice_config_version` (the
approved voice config version that resolved it) and `voice_fallback_reason` (`voice_retired`,
`voice_unavailable` or `voice_not_entitled`, else empty). A segment row has its own `slide_id`
(`<slide>__s<index>`), its caption text, content hash and object keys, so Speaker order, the
actual voice/config and the alignment reference live with the manifests in Postgres. A Character's
`voice_key` resolves only through the approved versioned voice config (engine `voices.json` and API
`voices.json`); no provider ids, voice cloning or persona inference. A retired, unknown or
unentitled voice uses the configured default voice for new synthesis only; stored audio and its
hash never change. Audio and alignment are the existing hash-keyed, versioned objects under
`lessons/narration/v1/…` with the protected asset copies and checksum manifests; restore resolves the
original audio and voices from the restored rows and objects without paid TTS (the backup fixture
restores a segment row and its asset reference). Unshared objects are purged within 30 days of
Lesson or account deletion by `narration.UnsharedObjectKeys`; assets still referenced by another Lesson
or an E15 snapshot stay under reference-counted retention. The restore-drill classification marks the
new columns reviewed-safe (bounded keys and codes, no names or text). Analytics add
`character_voice_fallback` (`speaker_key`, `reason_code`, `voice_config_version`; one per speaker and
reason per run) and the existing `narration_generated` and `narration_cache_hit` gain `voice_key` and
`speaker_key`; no spoken text, name, persona or provider id ever reaches PostHog or logs. PostHog and
device audio caches are disposable derived state, never the recovery source. Segments never spend
`character_create` Credits; newly synthesized characters use the existing narration reservation.

### E16-01 private Course steering

| Table | Data | Export/deletion | Backup/retention |
|---|---|---|---|
| `course_instructions` | Learner/Course ids, style/focus text, scope/status, version, added time, applied Lesson id, allow verdict, screening policy and bounded usage | Full owner export; cascading account/Course erasure, including restore tombstone replay | Nightly encrypted dump; soft deletion retained 30 days, purged hourly and before dumps; anonymized drills redact text |
| `lesson_instruction_snapshots` | Job id, Learner id, instruction ids/text/scope/version/time and screening version | Independent pinned content; full owner export, cascading job/account erasure | Nightly encrypted dump with restore fixtures; retained with historical Lesson, independent of mutable/soft-deleted instruction rows; anonymized drills redact text |
| `steering_config` | Non-personal limits: 500 characters, 20 active, 4,000 total, 10 adds/Course/hour | Operational configuration, no Learner data | Nightly dump; server reads limits, hard ceilings prevent expanding v1 prompt envelope |

Rejected raw text is never persisted. Analytics retain only closed enums, ids, lengths as buckets and bounded usage; consent applies to every event. Published Course copies are refused until E16-05.

### E16-02 edit, delete and scope of Course instructions

No new Learner tables or columns. Edits update `course_instructions` in place (text, scope, `version`+1, screening version/usage when the text changed); `added_at` is kept so conflict precedence stays stable. Delete is a soft delete (`status='deleted'`, `deleted_at`); `course_instructions_deleted_purge` (migration `20261115181602`) backs the hourly purge of rows deleted more than 30 days ago. Snapshots in `lesson_instruction_snapshots` are never edited or purged by instruction edits/deletes, so Lesson test Retry variants keep the original text. Export, account erasure and nightly dump coverage are unchanged from E16-01 (focused deletion/purge checks in `services/api/internal/steering`). Re-plan proposals (E16-07/08) will use their own 7-day policy and are not touched by the 30-day instruction purge. Analytics add `course_instruction_edited` and `course_instruction_deleted` with closed enums only; no text.

### E15-07 public marketplace listings

Postgres `marketplace_listings` (course id, owner id, screened draft id, listed version, title and description copied from the passing draft, category from the fixed taxonomy, language, up to 10 topic tags, lesson counts, a `simple` full-text `tsvector` over title, tags and description, `published_at`, `delisted_at`) and `marketplace_listing_stats` (30-day enrollments, completion rate, popularity score, rating sum and count) are new tables linked to a learner through the Course. `course_id` and `owner_id` cascade from `courses` and `learners`, so account deletion erases both; the draft id is `ON DELETE SET NULL`. They hold the owner's public listing choices only: no search text, viewer, IP or session. Ranking inputs are recomputed from `course_copies`; `rating_sum` and `rating_count` are written by the ratings slice (E15-08) and are zero until then. Both tables are in the nightly encrypted dump (the fixture compares every row, including the search vector, after restore) and are listed in the privacy export (`marketplace_listings`: course, version, category, language, tags, dates) and deletion policy (`erased`).

Redis holds derived catalogue result pages only (`marketplace:v1:page:<hash>` with a short TTL and the registry set `marketplace:v1:keys`). Nothing in it is a source of truth: it is not backed up, losing it rebuilds on the next read, and every delist, list or stats refresh deletes all cached pages at once. Pages hold the same public card fields the API returns (title, description clip, creator username, aggregates), never a viewer id; a signed-in viewer with a block bypasses the cache.

PostHog gets `marketplace_browsed` (category, language, sort, result count, whether a cursor was used), `marketplace_searched` (the same plus `query_length`; the search text is never sent, stored or logged) and `course_viewed` (course UUID, version, `surface: marketplace`). Anonymous reads are attributed to the operations identity with no visitor id, and opted-out learners send nothing. The release flag `MARKETPLACE_ENABLED` defaults to off; the listing caps, page size, Bayesian minimum count and prior, and cache TTL are environment configuration (see `.env.example`). No new third-party service, proto change or AI behavior.

### E15-06 course invites and notifications

Postgres `course_invites` (invite id, Course id, sender and recipient learner UUIDs, `operation_key`, `method` username/friend, `status` pending/accepted/declined/expired/revoked, `cancel_reason` block, `delivered`, `read_at`, `created_at`, `expires_at`, `resolved_at`, `copy_course_id`) is a new learner-linked table. It stores learner ids only, never a Username, so a rename changes nothing; a Course title is read from `courses` at display time and no private Course material is copied. `sender_id`, `recipient_id` and `course_id` cascade, so account deletion erases every invite the learner sent or received. `delivered=false` marks an invite refused by the recipient's `course_invites_from` setting: the sender sees it as pending, it counts toward the daily cap and nothing is delivered. The in-app inbox is the invite row itself (bounded to 50 entries); `course_invite_deliveries` (invite id, `channel` in_app/push, `status` pending/sent/suppressed/failed, `attempts`, `created_at`, `sent_at`) is the outbox, unique per invite and channel so delivery never repeats. Push is sent only through the adapter interface, which is disabled by default and a fake in tests and dev (ADR 0012: no APNs/FCM credentials exist); a push message carries the recipient id, invite id and the kind `course_invite`, nothing else.

Both tables are in the nightly encrypted dump (the backup fixture restores a pending invite with its delivery rows and a declined one, and checks an erased learner's invites are gone). Final invites (accepted, declined, expired, revoked) are purged 90 days after `resolved_at` by the invite sweep (`SHARING_INVITE_PURGE_DAYS`); pending invites expire at 30 days (`SHARING_INVITE_EXPIRY_DAYS`). Privacy export lists the learner's sent and received invites (id, direction, Course id, method, status, dates, the other learner's current Username; undelivered invites and block cancellations are never shown to the recipient and appear to the sender as pending); policy `course_invites: erased_final_purged_90_days`, `course_invite_deliveries: erased_with_invite`. PostHog gets `course_invite_sent` (method, Course UUID, invite UUID), `course_invite_accepted`, `course_invite_declined` (Course and invite UUIDs) and `course_enrolled_published` with `entry_point: invite`: no Username, title or Slide text, and nothing for opted-out learners. Limits come from `SHARING_INVITES_PER_DAY` (20), `SHARING_INVITE_EXPIRY_DAYS` (30), `SHARING_INVITE_PURGE_DAYS` (90) and `SHARING_PUSH_MAX_ATTEMPTS` (3); `PUSH_ADAPTER` (`disabled` default, `fake` outside production) and the secret-store variables `PUSH_APNS_KEY_ID`, `PUSH_APNS_TEAM_ID`, `PUSH_APNS_KEY_P8` and `PUSH_FCM_SERVICE_ACCOUNT_JSON` are documented in `.env.example` and never enable anything until the live transport lands with E15-12. No new third-party service, proto change or AI behavior.

### E15-05 republished versions, copy updates and archived lessons

Postgres `publication_drafts` gains `changelog` (owner text, at most 1000 characters, 500 by default through `SHARING_MAX_CHANGELOG_LENGTH`; free text, so the restore-drill anonymizer redacts it) and `republish` (counts toward `SHARING_MAX_REPUBLISHES_PER_DAY`, default 3 per Course per rolling day); both are frozen by the immutability trigger like the snapshot. Version lineage is the `(course_id, number)` sequence; the live version is the latest `pass`. `course_lesson_stubs.lesson_key` is the stable lesson key (32 hex characters derived from the owner stub id, stored on the owner stub at the first draft, carried in every snapshot lesson as `key`, copied to learner copies); `archived_at` and `archived_from_version` mark lessons removed upstream, which sit in a hidden `course_units` row (`archived_at` set) so they stay in the learner's history with their tests, progress, notes and generated content. `course_copies` gains `lock_version` (optimistic lock: an update must present the current value and increments it), `forked_at` (steered copies never get updates, ADR 0012) and `updated_at`.

All columns are in the nightly encrypted dump; a restore keeps the pin, lock version and archived lessons (backup fixture) and every pin and manifest still resolves. Published objects under `lessons/published/<draft id>/` are retained while a copy pins the draft or any copy lesson manifest points into it (`RetainedObjectPrefixes`); purge belongs to E15-11. Privacy export lists a learner's own versions with changelog and each copy's version, lock version and fork flag; erasure follows the existing `publication_drafts` and `course_copies` policies. PostHog gets `course_republished` (course UUID, version, lesson count, verdict enum) and `course_update_applied` (copy and source course UUIDs, from/to version, kept/added/archived counts): never a title, changelog text or lesson content, and nothing for opted-out learners.

### E16-03 prompt-injection hardening of Course instructions

No new tables or columns. Hardening reuses what E16-01 stores: `course_instructions.screening_verdict`, `screening_version` and the bounded `screening_usage` (provider, model, token counts, latency; never the classifier prompt or any learner text) stay in the nightly dump and restore fixtures, and the instruction text follows instruction deletion (soft delete, 30-day purge, cascading erasure). Refused text (deterministic or classifier) is never stored. A rejected instruction or a classifier timeout writes nothing, so private Course learning continues from the instructions already saved. Generated Lessons that echo the prompt, an instruction, or arrive with a weakened test are refused before settlement (reservation released, nothing persisted). PostHog receives only closed reasons: `course_instruction_rejected` (`reason_code`, now including the closed set above) and the sanitized review signal `course_instruction_output_flagged` (Course UUID and `reason_code` of `prompt_leak`, `test_weakened` or `malformed_output`), plus `$ai_generation` for screening; never instruction text, generated text or prompts, and nothing for opted-out learners.

### E16-05 fork a published copy before steering

Postgres `course_copies` gains `forked_at_lesson` (nullable uuid, `ON DELETE SET NULL` to `course_lesson_stubs`): the first Lesson not yet unlocked when the Learner confirmed the fork warning; `forked_at` (E15-05) says the copy is forked and stays set when every Lesson was already unlocked. No new table. On confirmation, locked Lessons from the marker on lose their copied published content (`generated_lessons`, slides, questions, retry pools of that copy only) so the Learner's own paid generation takes over; earlier Lessons, progress and the published snapshot objects under `lessons/published/<draft id>/` are untouched. Deleting every instruction never clears the marker. The column is in the nightly encrypted dump (the backup fixture restores a marker and checks it still points at its lesson), in the privacy export as `forked_at_lesson`, and goes with the copy on account erasure. PostHog receives `course_forked_from_published` (Course UUID and numeric `fork_lesson_index`) and `course_instruction_added` with `is_course_copy=true`; never instruction text.
### E15-08 course reviews
- `course_reviews`: session-owned stars, optional review text, reviewed version and verdict. Nightly Postgres dump, account export. Explicit review deletion removes the rating contribution. Account erasure sets learner_id to NULL and clears text via a database trigger; anonymous stars remain in the aggregate, without a stored name or profile reference. Pending/blocked text is never included in public payloads.
- `course_review_screenings`: text-free verdict, closed reason codes, policy version, attempt count, fallback and platform USD nanos. Nightly dump, own export; one-year retention and cascade erasure on account or review deletion.
- `course_review_submissions`: opaque actor/id/timestamp counter, rolling 24-hour expiry, own export and cascading account erasure. No text or IP stored.
- Restore anonymizer redacts review text and classifies every new text/array column. Synthetic dumps exercise screened reviews, screening history, counters and anonymous aggregate preservation after restored account erasure. Derived Redis caches are not backed up; reviews read Postgres directly.

### E15-09 reports and reported-course hiding
- `content_reports`: private report (target type course/review/user, target id, optional course id, reporter, configured reason, optional text of at most 500 characters, status, merge count). Nightly Postgres dump; the reporter's own export lists their reports. Never returned to the owner, the target or any other learner, never in analytics, never screened by a model. Retention is three years (`SHARING_REPORT_RETENTION_DAYS`, default 1095, purged by `Maintain`). Erasing the reporter sets `reporter_id` to NULL and a database trigger clears `text`, including restored rows; the report, reason and the hide decision stay for the retention window. Reports about an erased user or deleted course stay too (no foreign key), for moderation history only.
- `content_report_submissions`: opaque reporter/id/timestamp counter for the rolling 10-per-day cap, 24-hour expiry, cascading erasure, no text.
- `moderation_queue_items`: course id, severity (highest configured reason severity), distinct-reporter count and opened time; no learner data, no text. Nightly dump; read model for E15-10.
- `marketplace_listings.hidden_at`: set at the distinct-reporter threshold; hides the course from lists, the Course page, reviews and marketplace enrollment until a moderator decides (E15-10). Existing copies are untouched. Redis catalogue pages are derived, invalidated at once and not backed up.
- Restore anonymizer redacts `content_reports.text` and classifies every new text column (`target_type`, `reason`, `status`) as reviewed safe. Synthetic dumps exercise reports, counters, queue and reporter erasure after restore.
- PostHog: `course_reported` (report id, course id when known, reason and target type enums) and `course_hidden_by_reports` (course id, reporter count). UUIDs and closed enums only, opt-out honoured, no report text.

### E15-10 moderation, takedowns and appeals
- `moderator_grants`: account id and grant time. Same pattern as `pricing_admin_grants`; granted by the project owner in the database (ADR 0012), no API. Revoked and erased with the account; included in the account export.
- `moderation_queue_items` (widened): course, review, user and held-publication targets (publication target id is the course id; `draft_id` points at the held draft). Severity, report count, opened and resolved time, no text. Items resolve with their action. Resolved rows are purged after `SHARING_MODERATION_RETENTION_DAYS` (default 1095 = three years).
- `moderation_actions`: append-only audit (trigger refuses UPDATE and DELETE; only account deletion may null `author_id` and `moderator_id`, only the retention purge may delete). Target, action (`dismiss`, `warn`, `delist`, `takedown`, `ban_publishing`, `restore_link`), the prior verdict. `restore_link` is a system-only action written when an overturned takedown re-activates the share link it revoked (issue #207), closed reason code, the reason text shown to the author (at most 1000 characters), severity flag, whether the listing was active, the prior verdict. Nightly Postgres dump. The author's export lists the actions about their content. Kept three years; account deletion pseudonymizes both person references and keeps the row.
- `moderation_appeals`: one per action (unique key), author text (at most 1000 characters), status `open`, `upheld` or `overturned`, deciding moderator and reason. A trigger refuses a decision by the acting moderator or the author and any second decision. Erasing the author clears the appeal text. Nightly dump, three-year retention with the action.
- `publishing_bans`: learner id and the action that set it; cascades with the account; export lists it. `courses.moderation_state` and `moderation_action_id` record a delisted or taken-down course (blocks relisting, republishing and new links until an appeal is overturned). `course_copies.blocked_at` and `blocked_action_id` mark copies blocked by a severe takedown; ordinary actions never touch copies.
- Restore anonymizer redacts `moderation_actions.reason`, `moderation_appeals.text` and `moderation_appeals.decision_reason`; the closed-vocabulary columns (`target_type`, `action`, `reason_code`, `prior_verdict`, `status`, `courses.moderation_state`) are reviewed safe. Synthetic dumps exercise the audit, an open appeal, the grant and a ban after restore, the append-only guard, and account erasure of a restored author.
- PostHog: `moderation_action` (action id, course id when known, action, reason code and target type enums; system action `restore_link` is deliberately excluded because `course_visibility_changed` covers the link restoration), `moderation_appeal` (action id, outcome `filed`, `upheld` or `overturned`) and `course_visibility_changed` with `cause=moderation`. UUIDs and closed enums only, never reason or appeal text or moderator identity, opt-out honoured.
- The Redis Marketplace catalogue is derived: every action that changes visibility invalidates it after commit; it is not backed up.

### E15-11 retained shared assets and recovery

- `course_copies.source_owner_id` (new, uuid, references `learners`, set null on delete): the creator of the source course at enrollment. It is null once the owner deletes their account, and the copy then shows "Created by deleted user" and keeps its lessons. It is the only owner reference on a copy; account deletion nulls it, and the copy owner's own deletion still removes the copy row. The privacy export of a copy owner is unchanged.
- `shared_asset_retention` (new): object prefix `lessons/published/<publication draft id>/`, live-copy count at the last pass, release time, purge time and purge-done time. No learner data and no text; a draft id is not personal data. Nightly dump; the restore anonymizer reviews `prefix` as safe. A prefix is released when no live copy pins it or holds a lesson manifest under it, and purged after `SHARING_ASSET_PURGE_DAYS` (30 days by default, at least 15). The count is recomputed under the row lock for every decision.
- Backup ledger `moderation-blocks/v1/<sha256(action id)>.json` and `<sha256(action id)>.lifted.json` (new, object storage next to `account-deletions/`): course hash and action hash only, never an id, author, reason or text. Written before a severe takedown commits (a ledger failure fails the takedown) and after an overturn commits. Kept with the backup bucket (write-once, no expiry or delete rights). Restore drills replay it.
- Owner unpublish revokes the link, delists, revokes pending invites and sets visibility private; it stores nothing new. Final invites are still purged 90 days after they resolve (E15-06).
- PostHog: `course_visibility_changed` (course id, `from`, `to`; no cause for an owner action) and `restore_drill_completed` (existing operations event, no keys or errors). No new events.
- Release readiness (moderator-only report) reads configuration and the schema; it stores nothing and never changes `MARKETPLACE_ENABLED`.
- Restore drill checks added: `copy pins resolve` and `moderation blocks`.
# E17-09 immutable published Characters

| Data | Store and backup | Deletion / restore |
|---|---|---|
| Content-only Casts, generated-Lesson Casts, independent content identities, schema/rig/voice versions, checksums and segments | `publication_drafts.snapshot`, included in Course content hash; encrypted nightly Postgres dump, 14 days | No prompts, owner IDs, private Character/version links or screening rows in exported payloads. Existing copies and Lesson snapshots remain independent after private library/account erasure. |
| Course-copy Cast pin | `course_copies.character_cast`, encrypted nightly dump, 14 days; included in learner export | Erased with enrolling learner; creator ownership/attribution is removed by existing E15 deletion. Completed Lessons keep their old Cast through E15 updates; explicit E16 confirmed fork permits future owned Cast selection. Anonymized drills redact Cast content. |
| Content-hash asset retention | `shared_character_assets` (`content_hash`, `object_key`, atomically recounted references and release/purge timestamps), nightly dump | Checked under a shared hash-row lock against independent publication, copy and Lesson references. Delete-marker only after last reference plus at least 30 days. No learner ownership. |
| Compiled original rig/SVG and referenced audio/alignment | Versioned application objects; encrypted nightly protected copies and key/source-version/SHA-256 manifests in backup storage | Protected versions/checksums restore without LLM/TTS. Protected copies roll off with the 14-day backup class. Retained readers/rigs remain through rollback; PostHog and device caches are disposable. |
| Safety suppression/tombstones | `character_suppressions`, nightly dump; append-only `character-suppressions/v1/` ledger contains only content identity and closed reason | Ownership-free safety overlay retained for restored references; replay before serving after restore/account deletion. Runtime substitutes approved defaults without changing immutable payloads or grading. |
| Publication analytics dedupe | `publication_drafts.character_event_emitted`, nightly dump | Version-scoped once-only marker, no content. Opt-out suppresses PostHog; analytics never supplies recovery state. |
| Generated Lesson player objects | Existing `lesson_manifests` and versioned `lessons/generated/<generated-lesson-id>/` objects, encrypted nightly dumps and protected asset manifests | An authorized first playback can idempotently materialize already validated, unlocked DB content; no LLM/TTS, progress or grading change. Concurrent reads share one advisory lock and one manifest. Protected bytes, including HTML checksums, restore with the database. |

E15-01 #228 (ADR 0013): `learners.birth_date` is a nullable Postgres `date`, collected once at first publish when unknown through authenticated `PUT /v1/me/birth-date`; corrections go through support. The conditional database write only fills a NULL date. A different subsequent date returns 409 `birth_date_locked`; an identical retry returns 204 without a write. It stores no time of birth, computed age, document or extra verification metadata. Accept only real ISO dates from 1900-01-01 through the server's current UTC date. The server computes calendar age for publish, republish and Share link rotation; publishing requires at least 18. Birth date is private account PII: included in the account export's `learners` row and erased with the learner row on account deletion, including deletion-ledger replay after restore. Existing encrypted nightly dumps and account retention (14 days, with the existing financial snapshot rotation) apply. The synthetic backup fixture round-trips the date; the restore-drill PII registry explicitly classifies it and anonymization replaces it with NULL, checked after restore. Neither birth date nor derived age is included in snapshots, AI input, logs or PostHog; no event is added.

# E15-12 owner narration audio in published snapshots (ADR 0013)

`publication_drafts.snapshot` lessons gain `narration_audio`: per slide the content hash, duration and character count of the owner's ready narration (hashes only, no object keys, voices, models or text; `narration_refs` is no longer written). New `published_narration_pins` (draft id, content hash, `unpinned_at`) keeps an asset while its snapshot is the live version of a public, unmoderated Course; it holds no learner id and no text, cascades from the draft and the asset, and is erased with them. `slide_narrations.shared_draft_id` (nullable, `ON DELETE SET NULL`) marks a row a shared copy received from a snapshot; the row stays learner-linked and is erased with the learner, Lesson or account like every `slide_narrations` row (export and deletion policy unchanged). Reused rows count as `narration_assets` references: the E14 retention window (default 30 days) starts after the last copy row, owner row and live pin are gone, and the unpin time of the snapshot starts the window for a pin. A severe takedown sets a blocked copy's reused rows to `disabled` (`failure_code` `moderation_blocked`) and releases their reference; an overturned appeal restores them (or deletes them if the asset is gone); a restore replay of a ledger block re-applies it. All tables and columns are in the nightly encrypted dump. Restore-drill anonymization: `slide_narrations.narration_text` stays redacted; the pin table has no free text. PostHog: no new event; reuse spends nothing and emits nothing.

# PostHog LLM analytics and ops tasks (US cloud)

`$ai_generation` events now carry the PostHog LLM analytics fields next to the operator fields: `$ai_model` (the model that served the call, for example `tencent/hy4-flash` or the `z-ai/glm-5.3-flash` fallback), `$ai_provider`, `$ai_input_tokens`, `$ai_output_tokens`, `$ai_latency` in seconds (`latency_ms` stays for operators), `$ai_total_cost_usd` (from `provider_cost_nanos`, absent when usage is unknown) and `$ai_trace_id` (the emitter's `trace_id`, else a fresh UUID). No prompt or completion text is sent.

`mise run api:posthog-verify` sends the allowlisted `duolify_integration_check` event (synthetic learner `5eed0000-0000-4000-8000-00000000c4ec`) through the API wrapper plus one `$ai_generation` (`feature = integration_check`, excluded from the dashboard) and confirms ingestion with a HogQL query. `mise run api:posthog-setup` creates or updates the dashboard "Duolify AI reliability and cost" (7 HogQL insights: generations by served model, fallback rate, error rate, latency p50/p95, cost by model, tokens, cache read share) by name, so it is safe to rerun. Both read `POSTHOG_HOST`, `POSTHOG_PROJECT_ID`, `POSTHOG_API_KEY` and `POSTHOG_PERSONAL_API_KEY`.

## Object storage erasure by class

Account erasure and the 30-day Course purge use one mechanism for private objects: the ledger `course_object_purges` (prefix, enqueued_at, purge_after, purged_at). Its rows are written in the same transaction as the row deletion (`accounts.QueuePrivateObjectPurges`, also on tombstone replay after a restore), outlive the learner (no foreign key, a prefix is a generated-lesson id, not personal data), and are drained by the API object sweep (`courses.SweepPurgedObjects`) 15 days later, longer than the 14-day nightly dumps. A prefix a live `lesson_manifests` row still names is skipped; a storage failure leaves the row pending and the next run retries; a second run is a no-op.

| Object class | Where | Owner / sharing | Erasure behaviour |
|---|---|---|---|
| Generated Lesson objects (slide HTML, manifest) | `lessons/generated/<generated-lesson-id>/` | Private to the learner | Ledgered on account erasure (new) and on Course purge; all object versions deleted after 15 days unless still referenced; the API uses the application identity |
| Published snapshot objects | `lessons/published/<publication draft id>/` | Shared with every copy; also the objects an enrolled copy's manifests point at | Never ledgered. Retained while any copy pins the draft or holds a manifest under it, purged by `shared_asset_retention` (at least 15 days after the last reference). Specs keep them across the author's deletion |
| Narration audio and alignment | `lessons/narration/v1/<sha256>/` | Content-hash, reference counted across Lessons | Not ledgered. Erasing the account cascades `slide_narrations`; the reference count drops and `narration` maintenance purges an unreferenced asset after its retention; an asset another learner still references stays |
| Shared character assets and compiled rigs | `lessons/character-rigs/<rig version>/<sha256>.svg` (`shared_character_assets`) | Content-hash, no learner ownership | Not ledgered. Deleted only after the last independent reference plus 30 days (unchanged) |
| Characters (spec, versions, screenings) | Postgres only | Private | Rows erased by cascade; no private character object exists in storage (`StoreRigAsset` has no caller) |
| Account data export | none: the JSON is returned in the HTTP response and encrypted client side; `expires_at` (7 days) is informational | Private | Nothing is stored server-side, so there is nothing to expire or delete |
| Notes (`quick_notes`) | Postgres only | Private | Rows erased by cascade; no notes export object is written |
| Shared demo bundle | `lessons/shared-demo/` | Shared, not learner data | Not touched |
| Authored example course objects | `lessons/examples/<slug>/v<N>/` | Shared, authored in Git, not learner data | Never purged: outside `lessons/published/` and `lessons/generated/`, rewritten byte for byte from the repository at enrollment and API start, and in the protected asset backup |
| Backup bucket dumps and protected asset copies | separate backup bucket | Operator | 14-day (general) and 35-day (financial) classes; `account-deletions/` and `moderation-blocks/` ledgers are never expired. Unchanged |

### First-run welcome and tour

`learner_profiles.welcome_state` and `tour_state` hold only `pending|skipped|completed` (no history or learner text). Existing profiles are exempt at migration; new profiles default pending. Authenticated `GET/PATCH /v1/me/onboarding` uses learner ownership and monotonic acknowledgments. Full-row account export includes both; account deletion and restore tombstones cascade the profile. The enum columns are explicitly registered safe in the backup anonymizer and enter nightly encrypted general dumps with 14-day retention. A learner-scoped localStorage cache/outbox (`duolify.onboarding.v1:<UUID>`) holds the same enums plus dirty-field names for offline retry, is expendable and is not backed up. A single-use topic handoff remains only in sessionStorage until consumed by the existing course brief. No new model calls are introduced. PostHog receives only the closed event/step/path/source enums documented in the first-run-onboarding-tour change, through the existing consent gate.

## Daily check-in Credits (ADR 0020)

`credit_check_ins`: Learner UUID, local date, IANA time zone, attendance time, frozen next-midnight time, granted amount and first-time flag. Indexed unique Learner/date; exported with the account and erased by account cascade/tombstone replay. Included in encrypted backups and restore registry; no content or email.

`credit_entries` kinds `check_in_grant` and `check_in_bonus` and `check_in` allocation provenance follow existing seven-year pseudonymous financial retention, export, erasure and backup rules. `credit_outbox` event `check_in_credits_granted` carries only amount, first_time, banked_after and capped plus common properties; existing consent and 90-day analytics-property retention apply.

Clerk erasure recovery: immutable `account-deletions/clerk-v1/<SHA-256>.bin` objects in the separate backup bucket contain AES-GCM encrypted Clerk subjects, authenticated to their keys and encrypted using HKDF purpose separation from the escrowed `JWT_SECRET`. They outlive database snapshots and are not expired; startup requeues independently of learner/provider rows. Preserve the key through auth-secret rotation by migrating ledger encryption with the old key. SQL queue identifiers remain purged from nonproduction dumps. No new SQL columns, analytics events or AI data.

Owner decision (2026-11-22): a published Course outlives its author's deleted account. Creator attribution is anonymized and retained snapshots and assets remain available to enrolled copies, subject to sharing retention and takedown rules; see ADR 0015 and `retain-shared-assets`.

## Example courses (authored)

Postgres `course_copies` gains `example_slug` (nullable closed slug, for example `javascript-essentials`) and the provenance `source = 'example'`; for these rows `source_course_id`, `source_owner_id` and `draft_id` are NULL and `version`/`content_hash` identify the authored file the copy is pinned to. One row per learner and slug (partial unique index). The learner's copy is an ordinary course (`courses`, `course_units`, `course_lesson_stubs`, `generated_lessons`, `lesson_slides`, `lesson_questions`, `lesson_retry_pools`, `lesson_manifests`), so progress, notes, bookmarks and chat follow the existing course rules: erased with the learner by cascade, removed with the course on deletion, included in the privacy export (`course_copies` lists `example_slug`) and in the nightly encrypted dump; the anonymizer treats `example_slug` as a non-personal closed value (course titles are still redacted). No Credit, pricing or engine record is created by enrolling or playing. PostHog gets `example_courses_viewed` (surface enum) and `example_course_enrolled` (slug from the authored list, surface enum, copy course UUID): no free text, nothing for opted-out learners.

## Row retention windows (row-retention-windows)

The worker River job `row_retention` (daily, unique per period, `RunOnStart`) deletes idempotency-only rows in batches of 5,000 (`ROW_RETENTION_BATCH_SIZE`) with `FOR UPDATE SKIP LOCKED`, so several worker replicas never double-delete. Windows: `lesson_playback_sync_events` 30 days (`PLAYBACK_SYNC_EVENT_RETENTION`), `lesson_test_answer_operations` 7 days (`LESSON_TEST_ANSWER_OPERATION_RETENTION`, floor `LESSON_TEST_SESSION_TTL`). Cadence: `ROW_RETENTION_SWEEP_INTERVAL` (default 24h). Migration `20261124330000` adds `created_at` indexes; no column or data change. Purge counts go to the worker JSON log only (no learner id, no PostHog event). Erasure is unchanged: both tables still cascade on account deletion. Dumps taken before a purge keep the rows for their 14-day life.

### Review questions (LQ-5)

Migration `20261204050000_lesson_test_review_questions` adds `lesson_test_answers.kind` (`test` default, or `review`), `lesson_test_answers.source_lesson_id` (set exactly when `kind = 'review'`, cascades with the Lesson) and the `review` value of `lesson_test_variant_snapshots.source`. No new table. The rows are in the nightly encrypted dump with their parent tables, erased with the learner by the existing cascades, and the anonymizer already redacts snapshot `prompt`, `choices`, `explanation` and `instruction_snapshot`. Review answers are the weak signal for choosing later review topics (most wrong answers first, then oldest pass); they are never read for the Lesson summary, retry variants or pass state. PostHog gets `review_question_answered` (`lesson_id`, `source_lesson_id`, `correct`): ids and a flag only, no question text, choices or explanation, nothing for opted-out learners.

# CB04 builder sessions

`builder_sessions` stores owner-scoped answers, checkpoint revision counters, the
authoritative lifecycle/revision, and plan/job/Course/selected-preview UUID references.
`builder_session_turns` appends ordered versioned typed envelopes; outlines, decks and
HTML remain in their own stores behind references. `builder_session_operations`
stores request hashes and original responses for idempotent replay. All three tables
are in encrypted nightly general dumps (14 days), full owner export and cascading
account erasure. The anonymizer clears answers, checkpoints, envelopes and saved
responses and hashes request keys. Restore fixtures compare complete rows before
anonymization, replay erasure and purge expired sessions before serving.

Unapproved sessions expire 30 days after the last accepted Learner save. Reads,
conflicts, replays and background checkpoints do not extend expiry. Approved
sessions follow Course lifetime and existing deletion grace. Expiry removes linked
unapproved Courses and generated rows and records immediate durable object-purge
intents, with no extra grace; account erasure does the same for unapproved builder
objects. Shared assets retain their existing reference/retention rules. Redis and
the versioned, owner-scoped localStorage recovery cache are disposable; local
storage is guarded against denial/corruption, cleared on sign-out or authoritative
404/erasure, and never overwrites a newer server revision. This persistence task
adds no model calls or analytics payloads; builder funnel instrumentation is CB18.


# CB05 builder plans

`builder_plans` holds one immutable row per session plan revision: the confirmed v2
brief it was planned from, the full proposed outline (units and Lessons), the "Why
this plan" bullets, the Lesson and unit counts and the estimate policy version
(`schedule_estimate.json`: `max(6, round(weeks * days_per_week * 0.9))`, ongoing =
eight-week horizon). The session and its `plan` block reference it by ID only. Rows
cascade with the session, so unapproved-session expiry and account erasure remove
them; the table is in the encrypted nightly general dump (14 days) and the owner
export, and the anonymizer clears `brief`, `units` and `rationale`. Planning is
platform-funded and free: no quote, reservation or ledger entry exists, only the
per-attempt provider usage events already used for platform-funded AI calls
(`task = course_plan`).

# CB17 free builder usage limits

`builder_limit_reservations` holds one row per reserved unit of free (platform-funded)
builder work: Learner ID, session ID, kind (`plan`, `preview`, `revision`), the
client Idempotency-Key, the maximum cost in nanos and lease/release times. It carries
no prompts, answers or outline text. Postgres is the source of truth, so per-Learner,
per-session and platform concurrency/spend/request limits hold across replicas and
restarts and a Redis loss resets nothing. The session ID has no foreign key so deleting
a session does not refund attempts. Rows are pruned 31 days after creation, cascade
with the Learner on account erasure, are not in the owner export (operational counters
only) and the anonymizer hashes `idempotency_key`. Limit values live in the pricing
config `limits.builder_free` (schema `internal/pricing/schema.json`, defaults for
development and tests in `DefaultBuilderFreeLimits`); a missing or invalid section
disables free builder provider work outside development and test.

# CB18 builder analytics

PostHog gets the `builder_*` events catalogued in the `course-builder-chat` analytics spec, plus
`$ai_generation` with `funding_mode` (`platform` before Approve, `approval` for the approved build)
and an opaque `request_id`. Properties are internal UUIDs, integer counts and closed enum IDs
only: never the topic, answers, feedback, rationale, Character text, prompts, HTML, URLs or raw
provider errors. The API allowlist drops any other property or value. Events honor the existing
opt-out: an opted-out or unknown Learner emits nothing and consumes no dedupe row, PostHog outages
are swallowed and persistent builder state stays authoritative.

`builder_analytics_events` holds one row per emitted terminal event: a one-way event ID (a hash of
Learner, event and persisted transition ID such as a turn, approval or operation key), the event
name and a timestamp. It carries no learner content, cascades with the Learner on account erasure
(PostHog person deletion follows the existing request), is in the encrypted nightly general dump
(14 days) so a restore replays no event, and is not in the owner export (operational ids only). The
anonymizer needs no change: every column is an id, kind or timestamp.

# CB12 builder creation and lesson 1 preview

`builder_creations` holds the one free Course creation of a session (unique per session): the
saved plan it was made from, the Create action ID, the job state (`queued`, `course_saved`,
`generating`, `validated`, `completed`, `failed`), the retry round and provider attempt, a Stop
request flag, a fixed `error_code` from the status.error catalogue, and a `checkpoint` that holds
the validated Lesson (slides, test, retry pools) and provider usage until it is published. The
checkpoint is what a restart or a retry resumes from, so a validated Lesson is never regenerated
and a saved Course is never saved twice. `builder_preview_versions` is append-only (a trigger
refuses updates): one row per immutable version with the complete protojson Lesson, plan
revision, base version, the content-addressed manifest key under `lessons/generated/<session>/`,
the manifest and content SHA-256 digests, slide count and duration. v1 is written here; CB13
adds v2..vN beside it. Create saves the Course, units, Lesson stubs (all `locked`) and enrollment
in one transaction; no learner quote, reservation, ledger entry or `lesson_generations` row exists
on this path and no remaining-lesson job is queued. Every provider ask first takes a CB17
`preview` reservation keyed by creation and attempt, so restarts do not consume capacity twice.
Both tables cascade with the session and Learner, are in the encrypted nightly general dump (14
days) and the owner export, and the anonymizer clears `checkpoint` and `lesson`. Expiry of an
unapproved session (30 days idle), Course deletion and account erasure record a durable
`course_object_purges` intent for the session prefix with no extra grace, and a job that finds its
session gone publishes nothing and queues the same purge. The owner reads a version through
`GET /v1/builder-sessions/{id}/previews/{version_id}`, which returns slides only (never tests or
retry pools). Provider usage uses the existing `$ai_generation` event with `task = builder_preview`.

# CB13 lesson preview revisions

`builder_revisions` holds one free revision job per accepted request: the explicit base version
(always the head and a current-plan version), the Idempotency-Key-derived request key (unique per
session, so one key is one job and one version), the allowlisted chips (`short`, `ex`, `simple`,
`voice`, `quiz`), up to 2000 characters of Learner feedback text, the job state (`queued`,
`generating`, `validated`, `completed`, `failed`), retry round and provider attempt, a Stop flag,
a fixed `error_code` and a `checkpoint` that holds the validated revised Lesson, its structured
diff and provider usage until the version is published. A partial unique index allows one open
revision per session. `builder_preview_versions` gains `revision_id` (unique, so a job writes one
version whoever executes it) and `diff`, the structured diff computed by the API from the two
stored decks (kinds `added`, `removed`, `changed`, `kept`; `removed` is shown as "Shorter") and
re-validated against both before publication. Rows stay immutable: v2..vN are appended beside v1
and the content-addressed objects under `lessons/generated/<session>/` are written once. A failed,
stopped or limit-rejected revision publishes only a `status.error` turn: the head, the selection
and every stored version are unchanged and nothing is charged. A completed revision selects the
new version; the Learner may select any current-plan version with
`PUT /v1/builder-sessions/{id}/selection`, and `GET /v1/builder-sessions/{id}/previews` lists the
versions with base, staleness and diff (never slides, tests or retry pools). "Warmer voice"
changes narration wording only: the API refuses a voice-only revision that touches a slide's
HTML, identity or order, and no audio or voice consent is involved. Provider usage uses the
existing `$ai_generation` event with `task = builder_revision`; every provider ask first takes a
CB17 `revision` reservation keyed by revision and attempt, so restarts and replays consume
capacity once. `builder_revisions` cascades with the session and Learner, is in the encrypted
nightly general dump (14 days) and the owner export, and the anonymizer redacts `feedback`,
clears `chips` and `checkpoint`, hashes `request_key` and empties the version `diff`. Expiry,
Course deletion and account erasure already purge the session object prefix that holds every
version's objects.

# CB15 builder approval (the only charge)

`builder_approvals` is the approval snapshot of a builder session: the saved plan (ID and
revision), the explicitly chosen immutable preview version and its content SHA-256, the session
revision the Learner approved against, the Course, the immutable quote (ID, pricing version,
maximum credits, expiry) and, once funds are held, the credit job. The quote is made at the existing
creation reservation price (the active pricing config's `outline` action) and records the plan and
version it was made for; the client sends no price. States: `pending` (snapshot and quote saved, no
funds held), `reserved` (funds held, session approved and build requested atomically), `settled`
(the full remaining build was captured once), `released` (held funds returned), `declined`
(insufficient funds or a cap: nothing held, no build) and `expired` (quote lapsed or superseded).
Unique indexes allow one pending snapshot and one reserved or settled approval per session, so a
replayed, racing or repeated Approve can never reserve twice. `builder_build_requests` is the
durable "build requested" row (one per session) that the CB16 worker consumes; this change builds
no Lesson. Creating, planning, previewing, revising and playing back write no quote, reservation,
allocation or ledger row. Quote and credit-job rows are financial records retained anonymized past
erasure; the approval and build-request rows cascade with the session and Learner, are in the
encrypted nightly general dump (14 days) and the owner export, and hold no free text (the Approve
action ID is a validated opaque identifier). Release and settlement go through the existing
`credits` reservation, release and settlement machinery. Settling a build where only some remaining
Lessons succeeded is an open question awaiting E12 sign-off (ADR 0026); until then nothing settles a
partial build and an abandoned hold is released by the credits reaper.

# CB16 builder build

`builder_build_lessons` is the durable build state of an approved builder Course: one row per plan
Lesson (approval, learner, outline ordinal, authored Lesson ID, Course Lesson stub, state `pending`,
`validated` or `installed`, provider attempts) with, while validated, the generated Lesson and the
delivered provider usage as JSON. The Lesson JSON is learner-derived content like the preview
versions: it is emptied in anonymized backups, cleared once the Lesson is installed, exported with
`builder_build_requests` (which gained stop flag, error code, round and lesson total) and erased
with the session and Learner. Installed Lessons live in the existing generated Lesson tables, so
they follow the Course's own retention, backup and erasure.
