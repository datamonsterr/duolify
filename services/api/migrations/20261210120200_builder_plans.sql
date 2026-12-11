-- +goose Up
-- CB05: immutable schedule-sized plan revisions of a builder session. The session row and its
-- transcript hold only references; the confirmed brief, outline and rationale live here.
CREATE TABLE builder_plans (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    plan_revision integer NOT NULL CHECK (plan_revision > 0),
    brief_revision integer NOT NULL CHECK (brief_revision > 0),
    estimate_policy_version integer NOT NULL CHECK (estimate_policy_version > 0),
    brief jsonb NOT NULL CHECK (jsonb_typeof(brief) = 'object'),
    units jsonb NOT NULL CHECK (jsonb_typeof(units) = 'array' AND jsonb_array_length(units) BETWEEN 1 AND 10),
    rationale jsonb NOT NULL CHECK (jsonb_typeof(rationale) = 'array' AND jsonb_array_length(rationale) BETWEEN 1 AND 3),
    unit_count integer NOT NULL CHECK (unit_count BETWEEN 1 AND 10),
    lesson_count integer NOT NULL CHECK (lesson_count BETWEEN 6 AND 76),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id, plan_revision),
    UNIQUE (id, session_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE
);
CREATE INDEX builder_plans_owner ON builder_plans(learner_id);

-- +goose Down
DROP TABLE builder_plans;
