-- +goose Up
-- CB12: one free (platform-funded) Course creation per builder session, and the immutable
-- lesson preview versions it produces. Versions are append-only: CB13 adds v2..vN beside v1.
CREATE TABLE builder_creations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    plan_id uuid NOT NULL,
    plan_revision integer NOT NULL CHECK (plan_revision > 0),
    action_id text NOT NULL CHECK (length(action_id) BETWEEN 1 AND 128),
    state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','course_saved','generating','validated','completed','failed')),
    -- Provider attempts the Learner explicitly asked for; part of every free-limit reservation key.
    attempt integer NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 20),
    -- Every start or explicit retry opens a new round; its progress and error turns carry it.
    round integer NOT NULL DEFAULT 1 CHECK (round BETWEEN 1 AND 40),
    stop_requested boolean NOT NULL DEFAULT false,
    error_code text CHECK (error_code IS NULL OR error_code IN ('unsupported_response','invalid_response','unavailable','timeout','stopped','limit_exceeded','conflict','insufficient_credits')),
    retry_after_seconds integer CHECK (retry_after_seconds IS NULL OR retry_after_seconds > 0),
    course_id uuid REFERENCES courses(id) ON DELETE CASCADE,
    lesson_stub_id uuid REFERENCES course_lesson_stubs(id) ON DELETE CASCADE,
    -- Validated Lesson (slides, test, retry pools) and usage, kept until published so a restart or
    -- retry never repeats the provider call. Cleared once the immutable version row exists.
    checkpoint jsonb CHECK (checkpoint IS NULL OR jsonb_typeof(checkpoint) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id),
    UNIQUE (id, session_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE,
    FOREIGN KEY (plan_id, session_id) REFERENCES builder_plans(id, session_id) ON DELETE CASCADE
);
CREATE INDEX builder_creations_owner ON builder_creations(learner_id);
CREATE INDEX builder_creations_open ON builder_creations(updated_at) WHERE state <> 'completed';

CREATE TABLE builder_preview_versions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    creation_id uuid NOT NULL,
    course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    plan_id uuid NOT NULL,
    plan_revision integer NOT NULL CHECK (plan_revision > 0),
    version_number integer NOT NULL CHECK (version_number > 0),
    base_version_id uuid,
    lesson_stub_id uuid REFERENCES course_lesson_stubs(id) ON DELETE CASCADE,
    -- Complete validated Lesson as protojson: slides, test and private retry pools.
    lesson jsonb NOT NULL CHECK (jsonb_typeof(lesson) = 'object'),
    manifest_key text NOT NULL CHECK (length(manifest_key) BETWEEN 1 AND 512),
    manifest_sha256 text NOT NULL CHECK (manifest_sha256 ~ '^[0-9a-f]{64}$'),
    content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    slide_count integer NOT NULL CHECK (slide_count > 0),
    duration_ms integer NOT NULL CHECK (duration_ms > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id, version_number),
    UNIQUE (id, session_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE,
    FOREIGN KEY (creation_id, session_id) REFERENCES builder_creations(id, session_id) ON DELETE CASCADE,
    FOREIGN KEY (base_version_id, session_id) REFERENCES builder_preview_versions(id, session_id) ON DELETE CASCADE
);
CREATE INDEX builder_preview_versions_owner ON builder_preview_versions(learner_id);
CREATE INDEX builder_preview_versions_course ON builder_preview_versions(course_id);

-- Earlier decks never change: a row is written once and only removed by cascade.
-- +goose StatementBegin
CREATE FUNCTION builder_preview_versions_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'builder preview versions are immutable';
END;
$$;
-- +goose StatementEnd
CREATE TRIGGER builder_preview_versions_immutable BEFORE UPDATE ON builder_preview_versions
    FOR EACH ROW EXECUTE FUNCTION builder_preview_versions_immutable();

-- +goose Down
DROP TRIGGER builder_preview_versions_immutable ON builder_preview_versions;
DROP FUNCTION builder_preview_versions_immutable();
DROP TABLE builder_preview_versions;
DROP TABLE builder_creations;
