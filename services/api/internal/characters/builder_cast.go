package characters

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/jackc/pgx/v5"
)

// BuilderPreviewCastKey is the lesson_cast_snapshots key of a builder Course's pinned guide Cast.
// Lesson 1 preview and every later preview revision (CB13) reuse the one snapshot stored here.
const BuilderPreviewCastKey = "builder-preview"

// BuilderGuideCast is the pure snapshot of one owned Character version as the sole guide speaker.
// It carries no supporter: a builder Course narrates with exactly the guide the Learner chose.
func BuilderGuideCast(r Record) LessonCastSnapshot {
	base, _ := ProjectDefaultCastManifest("", "")
	cast := base.Cast
	cast.CastSource, cast.CastVersion, cast.FallbackUsed = "custom", 1, false
	speaker := PinnedSpeaker{SpeakerKey: "guide", Role: "guide", CharacterID: r.ID, CharacterVersion: r.Version, Spec: r.Spec}
	if r.Checksum != "" && !r.ReadOnly {
		speaker.Document = r.Document
	}
	cast.Speakers = map[string]PinnedSpeaker{"guide": speaker}
	return cast
}

// PinBuilderCast pins the exact owned Character version into an immutable snapshot for the Course.
// An existing snapshot wins, so retries and revisions keep the original. ok is false when the
// Character is no longer the Learner's live Character; nothing is pinned then.
func (s *Service) PinBuilderCast(ctx context.Context, owner, course, characterID string, version int) (LessonCastSnapshot, bool, error) {
	if cast, found, err := s.BuilderCast(ctx, owner, course); found || err != nil {
		return cast, found, err
	}
	var raw []byte
	var sum *string
	err := s.pool.QueryRow(ctx, `SELECT v.spec,v.compile_sha256 FROM characters c JOIN character_versions v ON v.character_id=c.id AND v.version=$3 WHERE c.id=$1::uuid AND c.learner_id=$2::uuid AND c.deleted_at IS NULL`, characterID, owner, version).Scan(&raw, &sum)
	if errors.Is(err, pgx.ErrNoRows) {
		return LessonCastSnapshot{}, false, nil
	}
	if err != nil {
		return LessonCastSnapshot{}, false, err
	}
	record := Record{ID: characterID, Version: version}
	if err = fillRecord(&record, raw, sum); err != nil {
		return LessonCastSnapshot{}, false, err
	}
	cast := s.SafeCast(ctx, BuilderGuideCast(record))
	payload, err := json.Marshal(cast)
	if err != nil {
		return cast, false, err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return cast, false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err = PinAssetReferences(ctx, tx, cast); err != nil {
		return cast, false, err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO lesson_cast_snapshots(course_id,learner_id,lesson_key,snapshot) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, course, owner, BuilderPreviewCastKey, payload); err != nil {
		return cast, false, err
	}
	if err = tx.Commit(ctx); err != nil {
		return cast, false, err
	}
	return s.BuilderCast(ctx, owner, course)
}

// BuilderCast reads the Course's pinned builder Cast without resolving any current data.
func (s *Service) BuilderCast(ctx context.Context, owner, course string) (LessonCastSnapshot, bool, error) {
	cast, err := s.SnapshotTx(ctx, s.pool, owner, course, BuilderPreviewCastKey)
	if errors.Is(err, ErrNotFound) {
		return LessonCastSnapshot{}, false, nil
	}
	return cast, err == nil, err
}
