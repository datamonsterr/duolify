-- +goose Up
CREATE TABLE topic_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  lesson_stub_id uuid REFERENCES course_lesson_stubs(id) ON DELETE SET NULL,
  topic_id text NOT NULL CHECK (length(trim(topic_id)) > 0),
  step smallint NOT NULL DEFAULT 1 CHECK (step IN (1, 3, 7, 21)),
  due_at timestamptz NOT NULL,
  successes integer NOT NULL DEFAULT 0 CHECK (successes >= 0),
  retired_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (learner_id, course_id, topic_id)
);
CREATE INDEX topic_schedules_due ON topic_schedules(learner_id, due_at) WHERE retired_at IS NULL;

ALTER TABLE lesson_test_answers
  ADD COLUMN confidence text NOT NULL DEFAULT 'none' CHECK (confidence IN ('sure', 'think_so', 'guess', 'none'));

CREATE TABLE review_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'in_progress' CHECK (state IN ('in_progress', 'completed', 'abandoned')),
  due_count integer NOT NULL DEFAULT 0 CHECK (due_count >= 0),
  questions jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(questions) = 'array'),
  streak_qualified boolean NOT NULL DEFAULT false,
  local_date date,
  time_zone text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_sessions_learner_state ON review_sessions(learner_id, state, created_at DESC);
CREATE INDEX review_sessions_streak_days ON review_sessions(learner_id, local_date) WHERE streak_qualified;

CREATE TABLE review_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES review_sessions(id) ON DELETE CASCADE,
  learner_id uuid NOT NULL REFERENCES learners(id) ON DELETE CASCADE,
  course_id uuid NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
  lesson_stub_id uuid REFERENCES course_lesson_stubs(id) ON DELETE SET NULL,
  question_id text NOT NULL,
  pool_question_id text,
  topic_id text NOT NULL,
  selected_index integer NOT NULL CHECK (selected_index >= 0),
  correct boolean NOT NULL,
  confidence text NOT NULL DEFAULT 'none' CHECK (confidence IN ('sure', 'think_so', 'guess', 'none')),
  operation_key text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, question_id)
);
CREATE UNIQUE INDEX review_answers_operation_key ON review_answers(learner_id, operation_key) WHERE operation_key IS NOT NULL;
CREATE INDEX review_answers_session ON review_answers(session_id);

-- +goose Down
DROP TABLE review_answers;
DROP TABLE review_sessions;
ALTER TABLE lesson_test_answers DROP COLUMN confidence;
DROP TABLE topic_schedules;
