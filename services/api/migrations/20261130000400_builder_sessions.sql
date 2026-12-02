-- +goose Up
CREATE TABLE builder_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    creation_key text NOT NULL CHECK (length(creation_key) BETWEEN 1 AND 128),
    schema_version integer NOT NULL DEFAULT 1 CHECK (schema_version = 1),
    revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
    state text NOT NULL DEFAULT 'guided' CHECK (state IN ('guided','details','planning','plan_ready','plan_failed','creating','create_failed','preview_generating','preview_ready','preview_failed','revising','building','built','build_failed')),
    answers jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(answers) = 'object'),
    checkpoint_revisions jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(checkpoint_revisions) = 'object'),
    plan_revision integer NOT NULL DEFAULT 0 CHECK (plan_revision >= 0),
    plan_id uuid,
    job_id uuid,
    course_id uuid REFERENCES courses(id) ON DELETE CASCADE,
    selected_preview_version_id uuid,
    approved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz DEFAULT now() + interval '30 days',
    UNIQUE (learner_id, creation_key),
    UNIQUE (id, learner_id),
    CHECK ((approved_at IS NULL) = (expires_at IS NOT NULL))
);
CREATE INDEX builder_sessions_expiry ON builder_sessions(expires_at) WHERE expires_at IS NOT NULL;
CREATE INDEX builder_sessions_owner ON builder_sessions(learner_id, updated_at DESC);

-- Each immutable envelope retains its original schema/payload versions. Decks,
-- outlines and job artifacts live behind references, never inside transcript rows.
CREATE TABLE builder_session_turns (
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    sequence integer NOT NULL CHECK (sequence > 0),
    turn_id text NOT NULL,
    envelope jsonb NOT NULL CHECK (jsonb_typeof(envelope) = 'object' AND octet_length(envelope::text) <= 131072),
    PRIMARY KEY (session_id, sequence),
    UNIQUE (session_id, turn_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE
);
CREATE INDEX builder_session_turns_owner ON builder_session_turns(learner_id);

CREATE TABLE builder_session_operations (
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
    request_hash text NOT NULL CHECK (length(request_hash) = 64),
    response jsonb NOT NULL,
    PRIMARY KEY (session_id, idempotency_key),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE
);
CREATE INDEX builder_session_operations_owner ON builder_session_operations(learner_id);

CREATE VIEW builder_session_documents AS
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

-- +goose Down
DROP VIEW builder_session_documents;
DROP TABLE builder_session_operations;
DROP TABLE builder_session_turns;
DROP TABLE builder_sessions;
