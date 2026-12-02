-- +goose Up
-- CB16: durable build state for the remaining Lessons of an approved builder Course. One row per
-- Lesson of the approved plan, in outline order. A validated Lesson is kept (so a restart or retry
-- never calls the provider again for it) until installed into the Course; an installed Lesson is
-- never regenerated. Installing writes content only: the Lesson stays locked behind the previous
-- Lesson's authoritative test pass, and nothing here records completion, XP or a pass.
ALTER TABLE builder_build_requests
    ADD COLUMN stop_requested boolean NOT NULL DEFAULT false,
    ADD COLUMN error_code text CHECK (error_code IS NULL OR error_code IN ('unsupported_response','invalid_response','unavailable','timeout','stopped','limit_exceeded','conflict','insufficient_credits')),
    -- Every start or explicit retry opens a new round; its progress and error turns carry it.
    ADD COLUMN round integer NOT NULL DEFAULT 1 CHECK (round BETWEEN 1 AND 40),
    ADD COLUMN total_lessons integer NOT NULL DEFAULT 0 CHECK (total_lessons >= 0);

CREATE TABLE builder_build_lessons (
    approval_id uuid NOT NULL REFERENCES builder_approvals(id) ON DELETE CASCADE,
    learner_id uuid NOT NULL,
    -- Outline order: unit position, then Lesson position. Ordinal 0 is Lesson 1 (the approved version).
    ordinal integer NOT NULL CHECK (ordinal >= 0),
    authored_id text NOT NULL CHECK (length(authored_id) BETWEEN 1 AND 128),
    lesson_stub_id uuid NOT NULL REFERENCES course_lesson_stubs(id) ON DELETE CASCADE,
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','validated','installed')),
    -- Provider attempts spent on this Lesson (bounded by the build).
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 20),
    -- Validated Lesson while state='validated'; cleared once installed.
    checkpoint jsonb CHECK (checkpoint IS NULL OR jsonb_typeof(checkpoint) = 'object'),
    -- Delivered provider usage kept for the single settlement; text-free.
    usage jsonb CHECK (usage IS NULL OR jsonb_typeof(usage) = 'array'),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (approval_id, ordinal),
    UNIQUE (approval_id, lesson_stub_id)
);
CREATE INDEX builder_build_lessons_owner ON builder_build_lessons(learner_id);

-- +goose Down
DROP TABLE builder_build_lessons;
ALTER TABLE builder_build_requests DROP COLUMN total_lessons, DROP COLUMN round, DROP COLUMN error_code, DROP COLUMN stop_requested;
