-- +goose Up
-- CB13: free (platform-funded) revisions of a lesson preview. Each accepted revision is one durable
-- job that appends an immutable version v2..vN beside v1; earlier versions never change.
CREATE TABLE builder_revisions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    -- The explicit base version: the head the Learner revised. Stale bases are refused up front.
    base_version_id uuid NOT NULL,
    plan_revision integer NOT NULL CHECK (plan_revision > 0),
    -- Derived from the Idempotency-Key: the same key yields one job and so one version.
    request_key text NOT NULL CHECK (length(request_key) BETWEEN 1 AND 128),
    action_id text NOT NULL CHECK (length(action_id) BETWEEN 1 AND 128),
    -- Allowlisted refinement chips and bounded free text. Learner-authored: anonymized in backups.
    chips text[] NOT NULL DEFAULT '{}' CHECK (cardinality(chips) <= 5 AND chips <@ ARRAY['short','ex','simple','voice','quiz']::text[]),
    feedback text NOT NULL DEFAULT '' CHECK (char_length(feedback) <= 2000),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','generating','validated','completed','failed')),
    -- Provider attempts the Learner explicitly asked for; part of every free-limit reservation key.
    attempt integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 20),
    round integer NOT NULL DEFAULT 1 CHECK (round BETWEEN 1 AND 40),
    stop_requested boolean NOT NULL DEFAULT false,
    error_code text CHECK (error_code IS NULL OR error_code IN ('unsupported_response','invalid_response','unavailable','timeout','stopped','limit_exceeded','conflict','insufficient_credits')),
    retry_after_seconds integer CHECK (retry_after_seconds IS NULL OR retry_after_seconds > 0),
    -- Validated Lesson, its structured diff and provider usage, kept until the immutable version
    -- row exists so a restart or retry never repeats the provider call.
    checkpoint jsonb CHECK (checkpoint IS NULL OR jsonb_typeof(checkpoint) = 'object'),
    version_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id, request_key),
    UNIQUE (id, session_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE,
    FOREIGN KEY (base_version_id, session_id) REFERENCES builder_preview_versions(id, session_id) ON DELETE CASCADE
);
CREATE INDEX builder_revisions_owner ON builder_revisions(learner_id);
-- One revision runs at a time per session: a second request while one is open conflicts.
CREATE UNIQUE INDEX builder_revisions_one_open ON builder_revisions(session_id) WHERE state NOT IN ('completed','failed');

-- A revised version names its base and carries the structured diff computed from the two decks.
-- Rows stay immutable (the CB12 trigger refuses updates); both columns are written at insert.
ALTER TABLE builder_preview_versions
    ADD COLUMN revision_id uuid,
    ADD COLUMN diff jsonb CHECK (diff IS NULL OR jsonb_typeof(diff) = 'array');
-- One version per revision, whoever executes the job.
CREATE UNIQUE INDEX builder_preview_versions_revision ON builder_preview_versions(revision_id) WHERE revision_id IS NOT NULL;

-- The session document also reports the head: the newest version of the current preview chain.
CREATE OR REPLACE VIEW builder_session_documents AS
SELECT s.id, s.learner_id, s.expires_at,
    jsonb_build_object(
      'schema_version', s.schema_version, 'session_id', s.id, 'revision', s.revision,
      'state', s.state,
      'stage', CASE WHEN s.state='guided' THEN 1 WHEN s.state='details' THEN 2
        WHEN s.state IN ('planning','plan_ready','plan_failed','creating','create_failed') THEN 3 ELSE 4 END,
      'answers', s.answers, 'checkpoint_revisions', s.checkpoint_revisions,
      'plan_revision', s.plan_revision, 'plan_id', s.plan_id, 'job_id', s.job_id,
      'course_id', s.course_id, 'selected_preview_version_id', s.selected_preview_version_id,
      'head_preview_version_id', (SELECT v.id FROM builder_preview_versions v WHERE v.session_id=s.id ORDER BY v.version_number DESC LIMIT 1),
      'approved_at', s.approved_at, 'expires_at', s.expires_at, 'updated_at', s.updated_at,
      'turns', COALESCE((SELECT jsonb_agg(t.envelope ORDER BY t.sequence)
        FROM builder_session_turns t WHERE t.session_id=s.id), '[]'::jsonb)
    ) AS document
FROM builder_sessions s;

-- +goose Down
CREATE OR REPLACE VIEW builder_session_documents AS
SELECT s.id, s.learner_id, s.expires_at,
    jsonb_build_object(
      'schema_version', s.schema_version, 'session_id', s.id, 'revision', s.revision,
      'state', s.state,
      'stage', CASE WHEN s.state='guided' THEN 1 WHEN s.state='details' THEN 2
        WHEN s.state IN ('planning','plan_ready','plan_failed','creating','create_failed') THEN 3 ELSE 4 END,
      'answers', s.answers, 'checkpoint_revisions', s.checkpoint_revisions,
      'plan_revision', s.plan_revision, 'plan_id', s.plan_id, 'job_id', s.job_id,
      'course_id', s.course_id, 'selected_preview_version_id', s.selected_preview_version_id,
      'approved_at', s.approved_at, 'expires_at', s.expires_at, 'updated_at', s.updated_at,
      'turns', COALESCE((SELECT jsonb_agg(t.envelope ORDER BY t.sequence)
        FROM builder_session_turns t WHERE t.session_id=s.id), '[]'::jsonb)
    ) AS document
FROM builder_sessions s;
DROP INDEX builder_preview_versions_revision;
ALTER TABLE builder_preview_versions DROP COLUMN diff, DROP COLUMN revision_id;
DROP TABLE builder_revisions;
