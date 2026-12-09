-- +goose Up
-- LQ-4: the Learner's answers to the preview's clarifying questions. They live on the outline draft,
-- so they share its retention (the brief's 30-day expiry), its erasure cascade and its export.
ALTER TABLE outline_drafts
    ADD COLUMN clarifications jsonb NOT NULL DEFAULT '[]'
    CHECK (jsonb_typeof(clarifications) = 'array' AND jsonb_array_length(clarifications) <= 3);

-- +goose Down
ALTER TABLE outline_drafts DROP COLUMN clarifications;
