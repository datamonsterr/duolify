-- name: CreateBuilderSession :one
INSERT INTO builder_sessions(learner_id, creation_key)
VALUES(sqlc.arg(learner_id)::text::uuid, sqlc.arg(creation_key)::text)
ON CONFLICT (learner_id, creation_key) DO UPDATE SET creation_key=EXCLUDED.creation_key
RETURNING id::text;

-- name: GetBuilderSession :one
SELECT document FROM builder_session_documents
WHERE id=sqlc.arg(id)::text::uuid AND learner_id=sqlc.arg(learner_id)::text::uuid
AND (expires_at IS NULL OR expires_at>now());

-- name: LockBuilderSession :one
SELECT id::text FROM builder_sessions
WHERE id=sqlc.arg(id)::text::uuid AND learner_id=sqlc.arg(learner_id)::text::uuid
AND (expires_at IS NULL OR expires_at>now()) FOR UPDATE;

-- name: GetBuilderOperation :one
SELECT request_hash, response FROM builder_session_operations
WHERE session_id=sqlc.arg(session_id)::text::uuid AND learner_id=sqlc.arg(learner_id)::text::uuid
AND idempotency_key=sqlc.arg(idempotency_key)::text;

-- name: SaveBuilderOperation :exec
INSERT INTO builder_session_operations(session_id,learner_id,idempotency_key,request_hash,response)
VALUES(sqlc.arg(session_id)::text::uuid,sqlc.arg(learner_id)::text::uuid,sqlc.arg(idempotency_key)::text,sqlc.arg(request_hash)::text,sqlc.arg(response)::jsonb);

-- name: AppendBuilderTurn :exec
INSERT INTO builder_session_turns(session_id,learner_id,sequence,turn_id,envelope)
VALUES(sqlc.arg(session_id)::text::uuid,sqlc.arg(learner_id)::text::uuid,sqlc.arg(sequence)::integer,sqlc.arg(turn_id)::text,sqlc.arg(envelope)::jsonb);

-- name: SaveBuilderSession :one
UPDATE builder_sessions SET revision=revision+1,
state=sqlc.arg(document)::jsonb->>'state',
answers=sqlc.arg(document)::jsonb->'answers',
checkpoint_revisions=sqlc.arg(document)::jsonb->'checkpoint_revisions',
plan_revision=(sqlc.arg(document)::jsonb->>'plan_revision')::integer,
plan_id=(sqlc.arg(document)::jsonb->>'plan_id')::uuid,
job_id=(sqlc.arg(document)::jsonb->>'job_id')::uuid,
course_id=(sqlc.arg(document)::jsonb->>'course_id')::uuid,
selected_preview_version_id=(sqlc.arg(document)::jsonb->>'selected_preview_version_id')::uuid,
approved_at=(sqlc.arg(document)::jsonb->>'approved_at')::timestamptz,
updated_at=clock_timestamp(),
expires_at=CASE WHEN sqlc.arg(document)::jsonb->>'approved_at' IS NOT NULL THEN NULL
 WHEN sqlc.arg(learner_activity)::boolean THEN clock_timestamp()+interval '30 days' ELSE expires_at END
WHERE id=sqlc.arg(id)::text::uuid AND learner_id=sqlc.arg(learner_id)::text::uuid
AND revision=sqlc.arg(expected_revision)::integer AND (expires_at IS NULL OR expires_at>clock_timestamp())
RETURNING revision;
