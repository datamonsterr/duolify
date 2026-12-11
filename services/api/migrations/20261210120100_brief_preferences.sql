-- +goose Up
-- Existing immutable JSON and hashes stay untouched; missing version means v1.
ALTER TABLE course_brief_revisions
 ADD COLUMN brief_schema_version integer NOT NULL DEFAULT 1
 CHECK (brief_schema_version IN (1,2));

-- +goose Down
ALTER TABLE course_brief_revisions DROP COLUMN brief_schema_version;
