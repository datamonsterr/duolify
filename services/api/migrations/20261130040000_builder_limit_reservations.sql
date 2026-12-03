-- +goose Up
-- CB17: durable counters for free (platform-funded) builder work. Postgres is the source of truth
-- so limits hold across replicas and restarts and a Redis loss cannot reset a funded budget.
-- A row is one reservation; a replayed (learner, kind, session, idempotency key) never adds one.
-- session_id has no foreign key on purpose: deleting a session must not refund its attempts.
CREATE TABLE builder_limit_reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    namespace text NOT NULL DEFAULT 'platform',
    learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    session_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('plan', 'preview', 'revision')),
    idempotency_key text NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
    cost_nanos bigint NOT NULL CHECK (cost_nanos > 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    released_at timestamptz,
    UNIQUE (namespace, learner_id, kind, session_id, idempotency_key)
);
CREATE INDEX builder_limit_reservations_learner ON builder_limit_reservations(namespace, learner_id, created_at);
CREATE INDEX builder_limit_reservations_platform ON builder_limit_reservations(namespace, created_at);

-- +goose Down
DROP TABLE builder_limit_reservations;
