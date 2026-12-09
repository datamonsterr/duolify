-- +goose Up
ALTER TABLE courses
    ADD COLUMN lesson_length text NOT NULL DEFAULT 'medium' CHECK (lesson_length IN ('short', 'medium', 'long'));

-- +goose Down
ALTER TABLE courses DROP COLUMN lesson_length;
