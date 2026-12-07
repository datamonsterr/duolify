//go:build integration

package interactions

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/datamonsterr/duolify/services/api/internal/store"
	"github.com/datamonsterr/duolify/services/api/migrations"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

func newDB(t *testing.T) *store.Store {
	t.Helper()
	ctx := t.Context()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("interactions"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.CleanupContainer(t, container)
	url, err := container.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	if err = migrations.Up(ctx, url); err != nil {
		t.Fatal(err)
	}
	db, err := store.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	return db
}

// seedLesson stores a generated Lesson with its interactions. Course rows only need ids here, so
// foreign keys are skipped on one connection while the course tree is written.
func seedLesson(ctx context.Context, t *testing.T, db *store.Store, owner, course string, n int) []string {
	t.Helper()
	if _, err := db.Pool.Exec(ctx, `INSERT INTO learners(id,display_name) VALUES($1::uuid,'Grader fixture') ON CONFLICT DO NOTHING`, owner); err != nil {
		t.Fatal(err)
	}
	conn, err := db.Pool.Acquire(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Release()
	if _, err = conn.Exec(ctx, `SET session_replication_role = replica`); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = conn.Exec(ctx, `SET session_replication_role = DEFAULT`) }()
	var unit string
	if err = conn.QueryRow(ctx, `INSERT INTO course_units(learner_id,course_id,authored_id,position,title) VALUES($1::uuid,$2::uuid,'u1',0,'Sky') RETURNING id::text`, owner, course).Scan(&unit); err != nil {
		t.Fatal(err)
	}
	answer := 1
	cards, _ := json.Marshal([]player.Interaction{
		{Kind: player.InteractionGuessFirst, SlideID: "s1", CheckpointID: "interaction-guess_first", Prompt: "Guess?", Choices: []string{"a", "b", "c"}, AnswerIndex: &answer},
		{Kind: player.InteractionExplainWhy, SlideID: "s2", CheckpointID: "interaction-explain_why", Prompt: "Why phases?", ModelAnswer: "Sun lights half.",
			KeyIdeas: []player.KeyIdea{{ID: "k1", Text: "the Sun lights half the Moon"}, {ID: "k2", Text: "we see a changing part"}}},
		{Kind: player.InteractionFreeRecall, SlideID: "s3", CheckpointID: "interaction-free_recall", Prompt: "Recall?", ModelAnswer: "All of it.",
			KeyIdeas: []player.KeyIdea{{ID: "k1", Text: "one"}, {ID: "k2", Text: "two"}}},
	})
	lessons := make([]string, n)
	for i := range lessons {
		if err = conn.QueryRow(ctx, `INSERT INTO course_lesson_stubs(learner_id,unit_id,authored_id,position,title,goal,status) VALUES($1::uuid,$2::uuid,'l'||$3::text,$3,'Moon','Observe','done') RETURNING id::text`, owner, unit, i).Scan(&lessons[i]); err != nil {
			t.Fatal(err)
		}
		if _, err = conn.Exec(ctx, `INSERT INTO generated_lessons(lesson_stub_id,course_id,learner_id,title,manifest) VALUES($1::uuid,$2::uuid,$3::uuid,'Moon',jsonb_build_object('interactions',$4::jsonb))`, lessons[i], course, owner, cards); err != nil {
			t.Fatal(err)
		}
	}
	return lessons
}

type grader struct {
	calls int
	err   error
}

func (g *grader) GradeFreeText(_ context.Context, r *enginev1.GradeFreeTextRequest) (*enginev1.GradeFreeTextResponse, error) {
	g.calls++
	if g.err != nil {
		return nil, g.err
	}
	res := &enginev1.GradeFreeTextResponse{}
	for _, idea := range r.GetKeyIdeas() {
		res.Ideas = append(res.Ideas, &enginev1.IdeaGrade{Id: idea.GetId(), Status: enginev1.IdeaStatus_IDEA_STATUS_PRESENT})
	}
	return res, nil
}

func decodeResult(t *testing.T, body []byte) Result {
	t.Helper()
	var r Result
	if err := json.Unmarshal(body, &r); err != nil {
		t.Fatal(err)
	}
	return r
}

func TestGradeInteractionAnswersWithCapsAndFailOpen(t *testing.T) {
	ctx := t.Context()
	db := newDB(t)
	const (
		owner  = "a2222222-2222-4222-8222-222222222222"
		course = "c2222222-2222-4222-8222-222222222222"
	)
	lessons := seedLesson(ctx, t, db, owner, course, 11)
	g := &grader{}
	s := New(Options{Pool: db.Pool, Grader: g, Enabled: true})
	path := func(lesson, kind string) string {
		return "/v1/courses/" + course + "/lessons/" + lesson + "/interactions/" + kind + "/grade"
	}

	// Graded: per key idea statuses and coverage; the text is kept with the attempt.
	w := serve(s, owner, path(lessons[0], "explain_why"), `{"answer":"The Sun lights half the Moon","input":"voice"}`)
	r := decodeResult(t, w.Body.Bytes())
	if w.Code != http.StatusOK || r.SelfCheck || len(r.Ideas) != 2 || r.Coverage == nil || *r.Coverage != 1 {
		t.Fatalf("graded: %d %s", w.Code, w.Body)
	}
	var text, input string
	var stored []byte
	if err := db.Pool.QueryRow(ctx, `SELECT answer_text,input,grades FROM lesson_interaction_answers WHERE learner_id=$1::uuid`, owner).Scan(&text, &input, &stored); err != nil {
		t.Fatal(err)
	}
	if text != "The Sun lights half the Moon" || input != "voice" || string(stored) != `{"k1": "present", "k2": "present"}` {
		t.Fatalf("stored %q %q %s", text, input, stored)
	}

	// Bad requests never reach the Engine.
	for _, bad := range []struct{ kind, body string }{
		{"guess_first", `{"answer":"x","input":"text"}`},
		{"explain_why", `{"answer":"   ","input":"text"}`},
		{"explain_why", `{"answer":"x","input":"audio"}`},
		{"explain_why", `{"answer":"x","input":"text","key_ideas":[]}`},
	} {
		if w = serve(s, owner, path(lessons[0], bad.kind), bad.body); w.Code != http.StatusBadRequest {
			t.Fatalf("%v: %d", bad, w.Code)
		}
	}
	if w = serve(s, owner, path("e2222222-2222-4222-8222-222222222222", "explain_why"), `{"answer":"x","input":"text"}`); w.Code != http.StatusNotFound {
		t.Fatalf("unknown lesson: %d", w.Code)
	}
	if w = serve(s, "b2222222-2222-4222-8222-222222222222", path(lessons[0], "explain_why"), `{"answer":"x","input":"text"}`); w.Code != http.StatusNotFound {
		t.Fatalf("another learner's lesson: %d", w.Code)
	}

	// At most 3 grades per Lesson.
	for range 2 {
		if r = decodeResult(t, serve(s, owner, path(lessons[0], "free_recall"), `{"answer":"one two","input":"text"}`).Body.Bytes()); r.SelfCheck {
			t.Fatalf("within lesson cap: %+v", r)
		}
	}
	calls := g.calls
	if r = decodeResult(t, serve(s, owner, path(lessons[0], "free_recall"), `{"answer":"again","input":"text"}`).Body.Bytes()); !r.SelfCheck || r.Reason != "lesson_limit" || g.calls != calls {
		t.Fatalf("lesson cap: %+v calls %d", r, g.calls)
	}

	// Engine failure fails open and still counts against the caps.
	g.err = errors.New("unavailable")
	if r = decodeResult(t, serve(s, owner, path(lessons[1], "explain_why"), `{"answer":"x","input":"text"}`).Body.Bytes()); !r.SelfCheck || r.Reason != "unavailable" {
		t.Fatalf("fail open: %+v", r)
	}
	g.err = nil

	// At most 30 per Learner per UTC day: 4 used, fill to 30 across Lessons.
	used := 4
	for _, lesson := range lessons[1:] {
		for i := 0; i < PerLesson && used < PerDay; i++ {
			if lesson == lessons[1] && i == 0 {
				continue // the failed call above already used one slot here
			}
			if r = decodeResult(t, serve(s, owner, path(lesson, "explain_why"), `{"answer":"x","input":"text"}`).Body.Bytes()); r.SelfCheck {
				t.Fatalf("within daily cap at %d: %+v", used, r)
			}
			used++
		}
	}
	calls = g.calls
	if r = decodeResult(t, serve(s, owner, path(lessons[10], "explain_why"), `{"answer":"x","input":"text"}`).Body.Bytes()); !r.SelfCheck || r.Reason != "daily_limit" || g.calls != calls {
		t.Fatalf("daily cap: %+v", r)
	}
}
