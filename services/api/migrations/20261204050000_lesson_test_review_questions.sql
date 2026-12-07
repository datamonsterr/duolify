-- +goose Up
-- Review questions (LQ-5): non-gating questions from earlier Lessons, snapshotted per test session.
ALTER TABLE lesson_test_answers
  ADD COLUMN kind text NOT NULL DEFAULT 'test' CHECK (kind IN ('test','review')),
  ADD COLUMN source_lesson_id uuid REFERENCES course_lesson_stubs(id) ON DELETE CASCADE;
ALTER TABLE lesson_test_answers
  ADD CONSTRAINT lesson_test_answers_review_source CHECK ((kind = 'review') = (source_lesson_id IS NOT NULL));
CREATE INDEX lesson_test_answers_review_source ON lesson_test_answers(learner_id, source_lesson_id) WHERE kind = 'review';

ALTER TABLE lesson_test_variant_snapshots DROP CONSTRAINT lesson_test_variant_snapshots_source_check;
ALTER TABLE lesson_test_variant_snapshots ADD CONSTRAINT lesson_test_variant_snapshots_source_check
  CHECK (source IN ('pool','pool_exhausted_fallback','safe_source_fallback','review'));

-- +goose Down
-- In-progress sessions queueing review items cannot resume once review rows are gone: abandon them first.
UPDATE lesson_test_sessions SET state='abandoned', updated_at=now()
WHERE state='in_progress' AND EXISTS (SELECT 1 FROM jsonb_array_elements(question_queue) q WHERE q->>'kind'='review');
DELETE FROM lesson_test_variant_snapshots WHERE source = 'review';
ALTER TABLE lesson_test_variant_snapshots DROP CONSTRAINT lesson_test_variant_snapshots_source_check;
ALTER TABLE lesson_test_variant_snapshots ADD CONSTRAINT lesson_test_variant_snapshots_source_check
  CHECK (source IN ('pool','pool_exhausted_fallback','safe_source_fallback'));
DROP INDEX lesson_test_answers_review_source;
ALTER TABLE lesson_test_answers DROP CONSTRAINT lesson_test_answers_review_source;
DELETE FROM lesson_test_answers WHERE kind = 'review';
ALTER TABLE lesson_test_answers DROP COLUMN source_lesson_id, DROP COLUMN kind;
