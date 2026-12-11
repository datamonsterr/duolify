package lessoncontent

import (
	"context"
	"encoding/json"
	"errors"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/jackc/pgx/v5"
)

// InstallInput is one validated generated Lesson to write into a Course Lesson stub.
type InstallInput struct {
	Owner, CourseID, StubID, Title string
	Lesson                         *enginev1.Lesson
	// Cast projects segment speakers into the stored slides; nil is plain narration.
	Cast *characters.LessonCastSnapshot
	// Manifest is extra generated_lessons manifest content (cast_key, instruction ids). The slide and
	// question counts are added here.
	Manifest map[string]any
}

// InstallLessonContentTx replaces the stored content of one Lesson stub: the generated Lesson row,
// its slides, test questions and private retry pools. It is the single writer of generated content
// for the learner-gated flow and for the builder's approved prebuild, so both store the same shape.
// It never changes the stub's status, writes no completion, XP or pass, and calls no provider. The
// retry pool of every tested topic is required.
func InstallLessonContentTx(ctx context.Context, tx pgx.Tx, in InstallInput) error {
	lesson := in.Lesson
	if lesson == nil {
		return errors.New("lesson required")
	}
	manifest := map[string]any{}
	for k, v := range in.Manifest {
		manifest[k] = v
	}
	manifest["slide_count"] = len(lesson.Slides)
	manifest["question_count"] = len(lesson.Test)
	manifestRaw, _ := json.Marshal(manifest)
	if _, err := tx.Exec(ctx, `
		INSERT INTO generated_lessons (lesson_stub_id, course_id, learner_id, title, manifest)
		VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)
		ON CONFLICT (lesson_stub_id) DO UPDATE SET title = EXCLUDED.title, manifest = EXCLUDED.manifest`,
		in.StubID, in.CourseID, in.Owner, in.Title, manifestRaw); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `DELETE FROM lesson_slides WHERE lesson_stub_id = $1::uuid`, in.StubID); err != nil {
		return err
	}
	for i, slide := range lesson.Slides {
		segmentsRaw := []byte("[]")
		if in.Cast != nil {
			segmentsRaw, _ = json.Marshal(characters.ProjectSegments(slide.Segments, *in.Cast))
		}
		if _, err := tx.Exec(ctx, `
			INSERT INTO lesson_slides (lesson_stub_id, learner_id, position, slide_id, html, duration_ms, narration, topic_ids, segments)
			VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
			in.StubID, in.Owner, i, slide.SlideId, slide.Html, slide.DurationMs, slide.Narration, slide.TopicIds, segmentsRaw); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM lesson_questions WHERE lesson_stub_id = $1::uuid`, in.StubID); err != nil {
		return err
	}
	for i, q := range lesson.Test {
		choicesRaw, _ := json.Marshal(q.Choices)
		if _, err := tx.Exec(ctx, `
			INSERT INTO lesson_questions (lesson_stub_id, learner_id, topic_id, position, prompt, choices, answer_index, explanation, variant_of)
			VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
			in.StubID, in.Owner, q.TopicId, i, q.Prompt, choicesRaw, q.AnswerIndex, q.Explanation, q.VariantOf); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM lesson_retry_pools WHERE lesson_stub_id = $1::uuid`, in.StubID); err != nil {
		return err
	}
	poolsByTopic := make(map[string][]*enginev1.Question)
	for _, tp := range lesson.VariantPool {
		if tp != nil && tp.TopicId != "" {
			poolsByTopic[tp.TopicId] = tp.Variants
		}
	}
	for _, q := range lesson.Test {
		variants := poolsByTopic[q.TopicId]
		if len(variants) == 0 {
			return errors.New("validated retry pool required")
		}
		variantsRaw, _ := json.Marshal(variants)
		if _, err := tx.Exec(ctx, `
			INSERT INTO lesson_retry_pools (lesson_stub_id, learner_id, topic_id, variants)
			VALUES ($1::uuid, $2::uuid, $3, $4)
			ON CONFLICT (lesson_stub_id, topic_id) DO UPDATE SET variants = EXCLUDED.variants`,
			in.StubID, in.Owner, q.TopicId, variantsRaw); err != nil {
			return err
		}
	}
	return nil
}
