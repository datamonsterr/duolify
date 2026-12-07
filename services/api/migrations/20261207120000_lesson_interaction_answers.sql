-- +goose Up
-- KR-2 interaction cards: one row per platform-paid free-text grade call. Learner text is kept
-- with the Lesson attempt for 30 days, grades (enums only) for 90 days (retention worker).
CREATE TABLE lesson_interaction_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  lesson_stub_id uuid NOT NULL REFERENCES course_lesson_stubs(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('explain_why', 'free_recall')),
  input text NOT NULL CHECK (input IN ('text', 'voice')),
  answer_text text CHECK (answer_text IS NULL OR char_length(answer_text) BETWEEN 1 AND 2000),
  -- {"k1":"present"} once graded; NULL while the call runs or when grading was unavailable.
  grades jsonb CHECK (grades IS NULL OR jsonb_typeof(grades) = 'object'),
  misconception boolean,
  coverage numeric(3,2) CHECK (coverage IS NULL OR coverage BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lesson_interaction_answers_lesson ON lesson_interaction_answers(learner_id, lesson_stub_id);
CREATE INDEX lesson_interaction_answers_day ON lesson_interaction_answers(learner_id, created_at);
CREATE INDEX lesson_interaction_answers_stub ON lesson_interaction_answers(lesson_stub_id);
CREATE INDEX lesson_interaction_answers_created ON lesson_interaction_answers(created_at);
CREATE INDEX lesson_interaction_answers_text ON lesson_interaction_answers(created_at) WHERE answer_text IS NOT NULL;

-- +goose Down
DROP TABLE lesson_interaction_answers;
