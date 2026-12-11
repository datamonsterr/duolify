// Package playerfixture supplies synthetic content to disposable test servers only.
// Production never imports this package or publishes fixtures on learner reads.
package playerfixture

import (
	"context"
	"crypto/sha256"
	"embed"
	"encoding/json"
	"fmt"

	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"
)

//go:embed slides/*.html
var slides embed.FS

// AssetOrigin is a synthetic public asset origin, never a live service.
const AssetOrigin = "https://assets.example.test"

// ManifestKey pins the Git-backed fixture content version.
const ManifestKey = "lessons/fixture-v1/manifest.json"

// Documents returns a fresh copy of the immutable fixture objects.
func Documents() map[string][]byte {
	m := player.ObjectManifest{Version: 1, Slides: []player.ObjectSlide{}}
	out := map[string][]byte{}
	captions := []string{"The sky is a map waiting to be explored.", "Stars are distant suns, shining across space.", "Notice how the sky changes as Earth turns."}
	explanations := []string{
		"The sky is a map waiting to be explored. Stars appear to move across the sky because Earth rotates.",
		"Stars are distant suns, shining across space. Their light takes years to reach our eyes on Earth.",
		"Notice how the sky changes as Earth turns once every twenty-four hours from west to east.",
	}
	for i, name := range []string{"one", "two", "three"} {
		raw, _ := slides.ReadFile("slides/" + name + ".html")
		key := "lessons/fixture-v1/" + name + ".html"
		sum := sha256.Sum256(raw)
		out[key] = raw
		m.Slides = append(m.Slides, player.ObjectSlide{ID: fmt.Sprintf("sky-%d", i+1), DurationMS: 3000, HTMLKey: key, HTMLSHA256: fmt.Sprintf("%x", sum), Assets: []string{}, Checkpoints: []player.Checkpoint{{ID: "explanation", AtMS: 1500}}, NarrationText: captions[i], Explanation: explanations[i]})
	}
	out[ManifestKey], _ = json.Marshal(m)
	return out
}

// Writer publishes fixture bytes into disposable object storage.
type Writer interface {
	Put(context.Context, string, []byte) error
}

// Publish validates fixture documents before committing the metadata reference.
func Publish(ctx context.Context, pool *pgxpool.Pool, objects Writer, owner, lesson string) error {
	documents := Documents()
	var manifest player.ObjectManifest
	if err := json.Unmarshal(documents[ManifestKey], &manifest); err != nil {
		return err
	}
	if err := player.ValidateManifest(manifest, AssetOrigin); err != nil {
		return err
	}
	for key, raw := range documents {
		if key != ManifestKey {
			if err := player.ValidateHTML(string(raw), AssetOrigin); err != nil {
				return err
			}
		}
	}
	for key, raw := range documents {
		if err := objects.Put(ctx, key, raw); err != nil {
			return err
		}
	}
	_, err := pool.Exec(ctx, `INSERT INTO lesson_manifests(lesson_id,learner_id,version,manifest_key) VALUES($1,$2,1,$3) ON CONFLICT(lesson_id) DO NOTHING`, lesson, owner, ManifestKey)
	return err
}

// Seed enrolls a synthetic fixture course through existing owned metadata. It
// neither invokes a model nor mutates any real learner course or wallet.
func Seed(ctx context.Context, pool *pgxpool.Pool, objects Writer, owner string) (string, error) {
	var lesson string
	if err := pool.QueryRow(ctx, `SELECT l.id::text FROM course_lesson_stubs l JOIN course_units u ON u.id=l.unit_id JOIN courses c ON c.id=u.course_id WHERE l.learner_id=$1::uuid AND l.authored_id='player-fixture' AND c.deleted_at IS NULL LIMIT 1`, owner).Scan(&lesson); err == nil {
		return lesson, Publish(ctx, pool, objects, owner, lesson)
	}
	quote, err := pricing.NewQuotes(pool).Create(ctx, owner, pricing.QuoteInput{Action: "cached_replay"})
	if err != nil {
		return "", err
	}
	tx, err := pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	creation, course, unit := uuid.NewString(), uuid.NewString(), uuid.NewString()
	lesson = uuid.NewString()
	if _, err = tx.Exec(ctx, `INSERT INTO course_creations(id,learner_id,draft_id,revision,quote_id,request,state,course_id) VALUES($1,$2,$3,1,$4,'{}','enrolled',$5)`, creation, owner, uuid.NewString(), quote.ID, course); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO courses(id,learner_id,creation_id,title) VALUES($1,$2,$3,'Everyday astronomy')`, course, owner, creation); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO course_units(id,learner_id,course_id,authored_id,position,title) VALUES($1,$2,$3,'player-fixture',0,'Meet the sky')`, unit, owner, course); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO course_lesson_stubs(id,learner_id,unit_id,authored_id,position,title,goal,status) VALUES($1,$2,$3,'player-fixture',0,'Why the sky changes','Explain how Earth turns','ready_to_generate')`, lesson, owner, unit); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO course_enrollments(learner_id,course_id) VALUES($1,$2)`, owner, course); err != nil {
		return "", err
	}
	if err = tx.Commit(ctx); err != nil {
		return "", err
	}
	return lesson, Publish(ctx, pool, objects, owner, lesson)
}

// Twin adds a second Lesson to the fixture Course whose manifest is the same object, so
// two Lessons carry identical narration text (E14-02 deduplication). Idempotent per owner.
func Twin(ctx context.Context, pool *pgxpool.Pool, owner, lesson string) (string, error) {
	var twin string
	err := pool.QueryRow(ctx, `SELECT id::text FROM course_lesson_stubs WHERE learner_id=$1::uuid AND authored_id='player-twin' LIMIT 1`, owner).Scan(&twin)
	if err == nil {
		return twin, nil
	}
	twin = uuid.NewString()
	tx, err := pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `INSERT INTO course_lesson_stubs(id,learner_id,unit_id,authored_id,position,title,goal,status)
		SELECT $2,learner_id,unit_id,'player-twin',position+1,'Why the sky changes, again',goal,status FROM course_lesson_stubs WHERE id=$1::uuid`, lesson, twin); err != nil {
		return "", err
	}
	if _, err = tx.Exec(ctx, `INSERT INTO lesson_manifests(lesson_id,learner_id,version,manifest_key) SELECT $1,learner_id,version,manifest_key FROM lesson_manifests WHERE lesson_id=$2::uuid`, twin, lesson); err != nil {
		return "", err
	}
	return twin, tx.Commit(ctx)
}

// InteractionsManifestKey pins the KR-2 interaction cards fixture manifest.
const InteractionsManifestKey = "lessons/fixture-interactions-v1/manifest.json"

// InteractionCards are the three KR-2 checkpoint cards of the interactions fixture Lesson:
// Guess first before Slide 1, Explain why after Slide 2 and Free recall after the last Slide.
func InteractionCards() []player.Interaction {
	answer := 1
	return []player.Interaction{
		{Kind: player.InteractionGuessFirst, SlideID: "sky-1", CheckpointID: player.InteractionCheckpoint(player.InteractionGuessFirst), Prompt: "Why do the stars seem to move?", Choices: []string{"The stars travel", "Earth rotates", "The Moon pulls them"}, AnswerIndex: &answer},
		{Kind: player.InteractionExplainWhy, SlideID: "sky-2", CheckpointID: player.InteractionCheckpoint(player.InteractionExplainWhy), Prompt: "Why does starlight take years to reach us?", ModelAnswer: "Stars are very far away and light travels at a finite speed.",
			KeyIdeas: []player.KeyIdea{{ID: "far", Text: "Stars are very far away"}, {ID: "speed", Text: "Light travels at a finite speed"}}},
		{Kind: player.InteractionFreeRecall, SlideID: "sky-3", CheckpointID: player.InteractionCheckpoint(player.InteractionFreeRecall), Prompt: "Write what you remember about the changing sky.", ModelAnswer: "Earth turns once a day, so the sky seems to move from east to west.",
			KeyIdeas: []player.KeyIdea{{ID: "turns", Text: "Earth turns once a day"}, {ID: "apparent", Text: "The sky only seems to move"}}},
	}
}

// SeedInteractions adds a second Lesson to the fixture Course whose manifest carries the KR-2
// cards, and the generated-lesson row the grade endpoint reads. Idempotent per owner.
func SeedInteractions(ctx context.Context, pool *pgxpool.Pool, objects Writer, owner string) (lesson, course string, err error) {
	base, err := Seed(ctx, pool, objects, owner)
	if err != nil {
		return "", "", err
	}
	err = pool.QueryRow(ctx, `SELECT id::text FROM course_lesson_stubs WHERE learner_id=$1::uuid AND authored_id='player-interactions' LIMIT 1`, owner).Scan(&lesson)
	if err != nil {
		lesson = uuid.NewString()
		tx, err := pool.Begin(ctx)
		if err != nil {
			return "", "", err
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err = tx.Exec(ctx, `INSERT INTO course_lesson_stubs(id,learner_id,unit_id,authored_id,position,title,goal,status)
			SELECT $2,learner_id,unit_id,'player-interactions',position+2,'Check what you know',goal,status FROM course_lesson_stubs WHERE id=$1::uuid`, base, lesson); err != nil {
			return "", "", err
		}
		if _, err = tx.Exec(ctx, `INSERT INTO generated_lessons(lesson_stub_id,course_id,learner_id,title,manifest)
			SELECT $1::uuid,u.course_id,$2::uuid,'Check what you know',jsonb_build_object('interactions',$3::jsonb)
			FROM course_lesson_stubs l JOIN course_units u ON u.id=l.unit_id WHERE l.id=$1::uuid`, lesson, owner, mustJSON(InteractionCards())); err != nil {
			return "", "", err
		}
		if err = tx.Commit(ctx); err != nil {
			return "", "", err
		}
	}
	var manifest player.ObjectManifest
	if err = json.Unmarshal(Documents()[ManifestKey], &manifest); err != nil {
		return "", "", err
	}
	manifest = player.WithInteractions(manifest, InteractionCards())
	if err = player.ValidateManifest(manifest, AssetOrigin); err != nil {
		return "", "", err
	}
	raw, err := json.Marshal(manifest)
	if err != nil {
		return "", "", err
	}
	if err = objects.Put(ctx, InteractionsManifestKey, raw); err != nil {
		return "", "", err
	}
	if _, err = pool.Exec(ctx, `INSERT INTO lesson_manifests(lesson_id,learner_id,version,manifest_key) VALUES($1,$2,1,$3) ON CONFLICT(lesson_id) DO NOTHING`, lesson, owner, InteractionsManifestKey); err != nil {
		return "", "", err
	}
	err = pool.QueryRow(ctx, `SELECT u.course_id::text FROM course_lesson_stubs l JOIN course_units u ON u.id=l.unit_id WHERE l.id=$1::uuid`, lesson).Scan(&course)
	return lesson, course, err
}

func mustJSON(v any) string {
	raw, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(raw)
}
