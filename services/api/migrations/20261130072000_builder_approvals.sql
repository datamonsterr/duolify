-- +goose Up
-- CB15: charge only on Approve. One approval snapshot per session binds the saved plan revision,
-- the explicitly chosen immutable preview version and an immutable quote at the existing
-- creation reservation price. Everything before it (questions, plan, Create, preview, revisions,
-- playback) stays platform-funded and writes no quote, reservation or ledger row.
CREATE TABLE builder_approvals (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    -- The Approve action's ID; a replayed action reuses its row and so its one quote and one reservation.
    action_id text NOT NULL CHECK (length(action_id) BETWEEN 1 AND 128),
    plan_id uuid NOT NULL,
    plan_revision integer NOT NULL CHECK (plan_revision > 0),
    version_id uuid NOT NULL,
    version_content_sha256 text NOT NULL CHECK (version_content_sha256 ~ '^[0-9a-f]{64}$'),
    course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    -- The session revision the Learner approved against.
    session_revision integer NOT NULL CHECK (session_revision > 0),
    -- Quote and credit job rows are financial records retained past erasure, so no foreign keys.
    quote_id uuid NOT NULL,
    pricing_version text NOT NULL CHECK (length(pricing_version) BETWEEN 1 AND 128),
    max_credits bigint NOT NULL CHECK (max_credits >= 0),
    quote_expires_at timestamptz NOT NULL,
    reservation_id uuid,
    -- pending: snapshot and quote saved, no funds held yet (a crash here is safe to replay).
    -- reserved: funds held and the session approved with its build request, atomically.
    -- settled: the full remaining build completed and the reservation was captured.
    -- released: held funds returned (build could not start, terminal failure, or lost a race).
    -- declined: refused for funds or limits; nothing was held.
    -- expired: the quote lapsed or the approval was superseded before funds were held.
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','reserved','settled','released','declined','expired')),
    reason_code text CHECK (reason_code IS NULL OR length(reason_code) BETWEEN 1 AND 64),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (state NOT IN ('reserved','settled') OR reservation_id IS NOT NULL),
    UNIQUE (id, session_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE,
    FOREIGN KEY (plan_id, session_id) REFERENCES builder_plans(id, session_id) ON DELETE CASCADE,
    FOREIGN KEY (version_id, session_id) REFERENCES builder_preview_versions(id, session_id) ON DELETE CASCADE
);
CREATE INDEX builder_approvals_owner ON builder_approvals(learner_id);
-- One live approval per Approve action: a replay reuses its row, a refused or lapsed one frees the ID.
CREATE UNIQUE INDEX builder_approvals_live_action ON builder_approvals(session_id, action_id) WHERE state IN ('pending','reserved','settled');
-- A session is charged at most once: only one approval may hold or have captured funds.
CREATE UNIQUE INDEX builder_approvals_one_charge ON builder_approvals(session_id) WHERE state IN ('reserved','settled');
-- Concurrent Approve requests of one session share a single pending snapshot (and so one quote).
CREATE UNIQUE INDEX builder_approvals_one_pending ON builder_approvals(session_id) WHERE state = 'pending';
CREATE INDEX builder_approvals_open ON builder_approvals(quote_expires_at) WHERE state = 'pending';

-- The durable "build requested" record. CB16's worker consumes it; this task never builds lessons.
CREATE TABLE builder_build_requests (
    approval_id uuid PRIMARY KEY REFERENCES builder_approvals(id) ON DELETE CASCADE,
    session_id uuid NOT NULL,
    learner_id uuid NOT NULL,
    course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
    plan_id uuid NOT NULL,
    plan_revision integer NOT NULL CHECK (plan_revision > 0),
    version_id uuid NOT NULL,
    state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','started','completed','failed','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (session_id),
    FOREIGN KEY (session_id, learner_id) REFERENCES builder_sessions(id, learner_id) ON DELETE CASCADE
);
CREATE INDEX builder_build_requests_owner ON builder_build_requests(learner_id);
CREATE INDEX builder_build_requests_open ON builder_build_requests(created_at) WHERE state IN ('requested','started');

-- +goose Down
DROP TABLE builder_build_requests;
DROP TABLE builder_approvals;
