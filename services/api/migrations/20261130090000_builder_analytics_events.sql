-- +goose Up
-- CB18: terminal builder analytics are emitted at most once per persisted transition. One row per
-- emitted event ID (a hash of session, persisted turn or job ID and event name). Rows hold ids and
-- an event name only: no learner content, so a restore replays nothing and cascades with the Learner.
CREATE TABLE builder_analytics_events (
    event_id text PRIMARY KEY CHECK (length(event_id) BETWEEN 1 AND 100),
    learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
    event_kind text NOT NULL CHECK (length(event_kind) BETWEEN 1 AND 64),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX builder_analytics_events_learner ON builder_analytics_events(learner_id);

-- +goose Down
DROP TABLE builder_analytics_events;
