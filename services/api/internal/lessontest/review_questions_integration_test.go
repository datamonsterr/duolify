//go:build integration

package lessontest_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/lessontest"
)

type reviewSeed struct {
	f       *reviewFixture
	unitID  string
	lessons map[string]string // authored id -> stub id
}

// seedReviewCourse extends the fixture Course (l1, l2) with a third Lesson l3 that is open for its test.
func seedReviewCourse(t *testing.T, f *reviewFixture, plan string) *reviewSeed {
	t.Helper()
	ctx := t.Context()
	s := &reviewSeed{f: f, lessons: map[string]string{}}
	if err := f.db.Pool.QueryRow(ctx, `SELECT unit_id::text FROM course_lesson_stubs WHERE id=$1::uuid`, f.lesson).Scan(&s.unitID); err != nil {
		t.Fatal(err)
	}
	rows, err := f.db.Pool.Query(ctx, `SELECT authored_id, id::text FROM course_lesson_stubs WHERE unit_id=$1::uuid`, s.unitID)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var a, id string
		if err := rows.Scan(&a, &id); err != nil {
			t.Fatal(err)
		}
		s.lessons[a] = id
	}
	rows.Close()
	var planArg any
	if plan != "" {
		planArg = plan
	}
	var l3 string
	if err := f.db.Pool.QueryRow(ctx, `INSERT INTO course_lesson_stubs(learner_id, unit_id, authored_id, position, title, goal, status, plan) VALUES ($1::uuid,$2::uuid,'l3',2,'Planets','Learn planets','current',$3::jsonb) RETURNING id::text`, f.owner, s.unitID, planArg).Scan(&l3); err != nil {
		t.Fatal(err)
	}
	s.lessons["l3"] = l3
	return s
}

// content gives a Lesson one test question and one stored retry variant per topic.
func (s *reviewSeed) content(t *testing.T, authored string, topics ...string) {
	t.Helper()
	id := s.lessons[authored]
	for i, topic := range topics {
		if _, err := s.f.db.Pool.Exec(t.Context(), `INSERT INTO lesson_questions(lesson_stub_id, learner_id, topic_id, position, prompt, choices, answer_index, explanation) VALUES ($1::uuid,$2::uuid,$3,$4,$5,'["right","wrong","other"]',0,$6)`,
			id, s.f.owner, topic, i, fmt.Sprintf("%s original %s", authored, topic), "explain "+topic); err != nil {
			t.Fatal(err)
		}
		variants, _ := json.Marshal([]map[string]any{{"question_id": "v-" + authored + "-" + topic, "topic_id": topic, "variant_of": "q", "prompt": fmt.Sprintf("%s review %s", authored, topic), "choices": []string{"right", "wrong", "other"}, "answer_index": 0, "explanation": "explain " + topic}})
		if _, err := s.f.db.Pool.Exec(t.Context(), `INSERT INTO lesson_retry_pools(lesson_stub_id, learner_id, topic_id, variants) VALUES ($1::uuid,$2::uuid,$3,$4)`, id, s.f.owner, topic, variants); err != nil {
			t.Fatal(err)
		}
	}
}

func (s *reviewSeed) passed(t *testing.T, authored string, ago time.Duration) {
	t.Helper()
	id := s.lessons[authored]
	if _, err := s.f.db.Pool.Exec(t.Context(), `UPDATE course_lesson_stubs SET status='done' WHERE id=$1::uuid`, id); err != nil {
		t.Fatal(err)
	}
	if _, err := s.f.db.Pool.Exec(t.Context(), `INSERT INTO lesson_completion_outbox(learner_id, course_id, lesson_id, passed_at) VALUES ($1::uuid,$2::uuid,$3::uuid, now()-$4::interval)`, s.f.owner, s.f.course, id, fmt.Sprintf("%d seconds", int(ago.Seconds()))); err != nil {
		t.Fatal(err)
	}
}

// wrong records earlier wrong answers for a topic of a past Lesson test.
func (s *reviewSeed) wrong(t *testing.T, authored, topic string, n int) {
	t.Helper()
	var sid string
	if err := s.f.db.Pool.QueryRow(t.Context(), `INSERT INTO lesson_test_sessions(lesson_stub_id, learner_id, state, question_queue) VALUES ($1::uuid,$2::uuid,'passed','[]') RETURNING id::text`, s.lessons[authored], s.f.owner).Scan(&sid); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < n; i++ {
		if _, err := s.f.db.Pool.Exec(t.Context(), `INSERT INTO lesson_test_answers(session_id, learner_id, question_id, topic_id, selected_index, correct) VALUES ($1::uuid,$2::uuid,'q',$3,1,false)`, sid, s.f.owner, topic); err != nil {
			t.Fatal(err)
		}
	}
}

type testQuestion struct {
	QuestionID string   `json:"question_id"`
	TopicID    string   `json:"topic_id"`
	Prompt     string   `json:"prompt"`
	Choices    []string `json:"choices"`
	Kind       string   `json:"kind"`
}

func (s *reviewSeed) getTest(t *testing.T, authored string) (out struct {
	Questions []testQuestion `json:"questions"`
	Total     int            `json:"total_topics"`
}) {
	t.Helper()
	code, _, raw := s.f.call("GET", "/v1/lessons/"+s.lessons[authored]+"/test", nil, s.f.token)
	if code != 200 {
		t.Fatalf("get test: %d %s", code, raw)
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

func reviewPrompts(qs []testQuestion) (prompts []string) {
	for _, q := range qs {
		if q.Kind == "review" {
			prompts = append(prompts, q.Prompt)
		}
	}
	return prompts
}

func TestReviewQuestionsNoneForFirstLesson(t *testing.T) {
	f := newReviewFixture(t)
	s := seedReviewCourse(t, f, "")
	s.content(t, "l1", "t-a")
	if _, err := f.db.Pool.Exec(t.Context(), `UPDATE course_lesson_stubs SET status='current' WHERE id=$1::uuid`, s.lessons["l1"]); err != nil {
		t.Fatal(err)
	}
	got := s.getTest(t, "l1")
	if len(got.Questions) != 1 || len(reviewPrompts(got.Questions)) != 0 {
		t.Fatalf("first Lesson must have no review questions: %+v", got.Questions)
	}
}

func TestReviewQuestionsRestrictedToPlanTargetsWeakestFirstAtMostTwo(t *testing.T) {
	f := newReviewFixture(t)
	s := seedReviewCourse(t, f, `{"review_lesson_ids":["l1"]}`)
	s.content(t, "l1", "t-a", "t-b", "t-c")
	s.content(t, "l2", "t-z")
	s.content(t, "l3", "t-g")
	s.passed(t, "l1", 3*24*time.Hour)
	s.passed(t, "l2", 2*24*time.Hour)
	s.wrong(t, "l1", "t-b", 3)
	s.wrong(t, "l1", "t-c", 1)
	s.wrong(t, "l2", "t-z", 9) // not a plan target, never offered

	got := s.getTest(t, "l3")
	want := []string{"l1 review t-b", "l1 review t-c"}
	if g := reviewPrompts(got.Questions); strings.Join(g, "|") != strings.Join(want, "|") {
		t.Fatalf("review prompts = %v, want %v", g, want)
	}
	if got.Total != 1 {
		t.Fatalf("review questions must not change total_topics: %d", got.Total)
	}
	for _, q := range got.Questions {
		if q.Kind == "review" && (len(q.Choices) != 3) {
			t.Fatalf("review question lacks choices: %+v", q)
		}
	}
}

func TestReviewQuestionsAnyEarlierPassedLessonOldestPassBreaksTies(t *testing.T) {
	f := newReviewFixture(t)
	s := seedReviewCourse(t, f, "")
	s.content(t, "l1", "t-a")
	s.content(t, "l2", "t-z")
	s.content(t, "l3", "t-g")
	s.passed(t, "l1", 5*24*time.Hour)
	s.passed(t, "l2", 1*24*time.Hour)
	got := s.getTest(t, "l3")
	want := []string{"l1 review t-a", "l2 review t-z"}
	if g := reviewPrompts(got.Questions); strings.Join(g, "|") != strings.Join(want, "|") {
		t.Fatalf("review prompts = %v, want %v (oldest pass first)", g, want)
	}
	// An unpassed earlier Lesson is never a candidate.
	f2 := newReviewFixture(t)
	s2 := seedReviewCourse(t, f2, "")
	s2.content(t, "l1", "t-a")
	s2.content(t, "l3", "t-g")
	if g := reviewPrompts(s2.getTest(t, "l3").Questions); len(g) != 0 {
		t.Fatalf("unpassed Lesson offered for review: %v", g)
	}
}

func TestReviewQuestionWrongIsNonGatingRecordedAndEmitsAnalytics(t *testing.T) {
	var mu sync.Mutex
	var delivered []map[string]any
	sink := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Batch []map[string]any `json:"batch"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		delivered = append(delivered, body.Batch...)
		mu.Unlock()
		_, _ = w.Write([]byte(`{"status":"Ok"}`))
	}))
	defer sink.Close()
	events, err := analytics.New("synthetic-review-key", sink.URL, func(context.Context, string) (bool, error) { return true, nil })
	if err != nil {
		t.Fatal(err)
	}
	f := newReviewFixtureWithEvents(t, events)
	s := seedReviewCourse(t, f, `{"review_lesson_ids":["l1"]}`)
	s.content(t, "l1", "t-a")
	s.content(t, "l3", "t-g")
	s.passed(t, "l1", 24*time.Hour)

	got := s.getTest(t, "l3")
	var review, gating testQuestion
	for _, q := range got.Questions {
		if q.Kind == "review" {
			review = q
		} else {
			gating = q
		}
	}
	if review.QuestionID == "" || gating.QuestionID == "" {
		t.Fatalf("want one review and one gating question: %+v", got.Questions)
	}
	l3 := s.lessons["l3"]

	code, out, raw := f.call("POST", "/v1/lessons/"+l3+"/test/answer", map[string]any{"question_id": review.QuestionID, "choice_index": 1}, f.token)
	if code != 200 {
		t.Fatalf("answer review: %d %s", code, raw)
	}
	if out["correct"] != false || out["passed"] != false || out["explanation"] != "explain t-a" || out["kind"] != "review" {
		t.Fatalf("wrong review response: %s", raw)
	}
	for _, key := range []string{"retry_variant", "offer_recap", "recap_slides"} {
		if _, ok := out[key]; ok {
			t.Fatalf("review answer must not carry %s: %s", key, raw)
		}
	}
	if out["resolved_topics"] != float64(0) || out["total_topics"] != float64(1) {
		t.Fatalf("review result counted in pass progress: %s", raw)
	}
	var variants int
	if err := f.db.Pool.QueryRow(t.Context(), `SELECT variants_served FROM lesson_test_sessions WHERE lesson_stub_id=$1::uuid`, l3).Scan(&variants); err != nil || variants != 0 {
		t.Fatalf("review wrong queued a retry variant: %d %v", variants, err)
	}

	// Recorded as a weak signal for the source topic.
	var kind, src string
	var correct bool
	if err := f.db.Pool.QueryRow(t.Context(), `SELECT kind, source_lesson_id::text, correct FROM lesson_test_answers WHERE kind='review'`).Scan(&kind, &src, &correct); err != nil {
		t.Fatalf("review answer not recorded: %v", err)
	}
	if src != s.lessons["l1"] || correct {
		t.Fatalf("recorded %s %v", src, correct)
	}

	// The pass state is unaffected: the gating question alone passes the test.
	code, out, raw = f.call("POST", "/v1/lessons/"+l3+"/test/answer", map[string]any{"question_id": gating.QuestionID, "choice_index": 0}, f.token)
	if code != 200 || out["passed"] != true {
		t.Fatalf("gating answer must pass despite wrong review: %d %s", code, raw)
	}
	var reviewWeak int
	if err := f.db.Pool.QueryRow(t.Context(), `SELECT count(*) FROM lesson_completion_summaries WHERE lesson_id=$1::uuid AND weak_topics::text LIKE '%t-a%'`, l3).Scan(&reviewWeak); err != nil || reviewWeak != 0 {
		t.Fatalf("review topic leaked into the Lesson summary: %d %v", reviewWeak, err)
	}

	if err := events.Close(); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	var seen int
	for _, ev := range delivered {
		if ev["event"] != "review_question_answered" {
			continue
		}
		seen++
		p := ev["properties"].(map[string]any)
		if p["lesson_id"] != l3 || p["source_lesson_id"] != s.lessons["l1"] || p["correct"] != false {
			t.Fatalf("review_question_answered props: %v", p)
		}
		raw, _ := json.Marshal(ev)
		if strings.Contains(string(raw), "l1 review") || strings.Contains(string(raw), "explain") {
			t.Fatalf("private text sent to PostHog: %s", raw)
		}
	}
	if seen != 1 {
		t.Fatalf("want 1 review_question_answered, got %d", seen)
	}
}

func TestReviewQuestionRightIsAlsoNotCountedAndResumes(t *testing.T) {
	f := newReviewFixture(t)
	s := seedReviewCourse(t, f, "")
	s.content(t, "l1", "t-a")
	s.content(t, "l3", "t-g")
	s.passed(t, "l1", 24*time.Hour)
	got := s.getTest(t, "l3")
	var review testQuestion
	for _, q := range got.Questions {
		if q.Kind == "review" {
			review = q
		}
	}
	l3 := s.lessons["l3"]
	code, out, raw := f.call("POST", "/v1/lessons/"+l3+"/test/answer", map[string]any{"question_id": review.QuestionID, "choice_index": 0}, f.token)
	if code != 200 || out["correct"] != true || out["passed"] != false || out["resolved_topics"] != float64(0) {
		t.Fatalf("right review: %d %s", code, raw)
	}
	// Resume keeps the session; the answered review question is gone from the queue.
	again := s.getTest(t, "l3")
	if len(reviewPrompts(again.Questions)) != 0 || len(again.Questions) != 1 {
		t.Fatalf("answered review question served again: %+v", again.Questions)
	}
	// A served review question cannot be answered twice.
	if code, _, _ = f.call("POST", "/v1/lessons/"+l3+"/test/answer", map[string]any{"question_id": review.QuestionID, "choice_index": 0}, f.token); code != 400 {
		t.Fatalf("replayed review answer: %d", code)
	}
}

func TestReviewQuestionsSkipArchivedLessonsAndUnits(t *testing.T) {
	for _, tc := range []struct{ name, sql string }{
		{"archived lesson", `UPDATE course_lesson_stubs SET archived_at=now() WHERE id=$1::uuid`},
		{"archived unit", `UPDATE course_units SET archived_at=now() WHERE id=(SELECT unit_id FROM course_lesson_stubs WHERE id=$1::uuid)`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newReviewFixture(t)
			s := seedReviewCourse(t, f, "")
			s.content(t, "l1", "t-a")
			s.content(t, "l3", "t-g")
			s.passed(t, "l1", 24*time.Hour)
			if got := s.getTest(t, "l3"); len(reviewPrompts(got.Questions)) != 1 {
				t.Fatalf("precondition: want one review question: %+v", got.Questions)
			}
			if _, err := f.db.Pool.Exec(t.Context(), `DELETE FROM lesson_test_sessions WHERE lesson_stub_id=$1::uuid`, s.lessons["l3"]); err != nil {
				t.Fatal(err)
			}
			if _, err := f.db.Pool.Exec(t.Context(), tc.sql, s.lessons["l1"]); err != nil {
				t.Fatal(err)
			}
			if got := s.getTest(t, "l3"); len(reviewPrompts(got.Questions)) != 0 {
				t.Fatalf("archived source must not supply review: %+v", got.Questions)
			}
		})
	}
}

func TestReviewQuestionsDisabledByFlag(t *testing.T) {
	f := newReviewFixtureWithOptions(t, nil, func(o *lessontest.Options) { o.ReviewQuestionsDisabled = true })
	s := seedReviewCourse(t, f, "")
	s.content(t, "l1", "t-a")
	s.content(t, "l3", "t-g")
	s.passed(t, "l1", 24*time.Hour)
	if got := s.getTest(t, "l3"); len(reviewPrompts(got.Questions)) != 0 || len(got.Questions) != 1 {
		t.Fatalf("disabled flag must add no review questions: %+v", got.Questions)
	}
}

func TestReviewMigrationDownAbandonsSessionsQueueingReview(t *testing.T) {
	f := newReviewFixture(t)
	s := seedReviewCourse(t, f, "")
	ctx := t.Context()
	var withReview, plain string
	q := `INSERT INTO lesson_test_sessions(lesson_stub_id, learner_id, state, question_queue) VALUES ($1::uuid,$2::uuid,'in_progress',$3::jsonb) RETURNING id::text`
	if err := f.db.Pool.QueryRow(ctx, q, s.lessons["l3"], f.owner, `[{"question_id":"r1","kind":"review","source_id":"r1","original_id":"r1","source_lesson_id":"`+s.lessons["l1"]+`"}]`).Scan(&withReview); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Pool.QueryRow(ctx, q, s.lessons["l2"], f.owner, `[{"question_id":"x","source_id":"x","original_id":"x"}]`).Scan(&plain); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile("../../migrations/20261204050000_lesson_test_review_questions.sql")
	if err != nil {
		t.Fatal(err)
	}
	_, down, ok := strings.Cut(string(raw), "-- +goose Down")
	if !ok {
		t.Fatal("missing down")
	}
	tx, err := f.db.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, down); err != nil {
		t.Fatal(err)
	}
	for id, want := range map[string]string{withReview: "abandoned", plain: "in_progress"} {
		var got string
		if err = tx.QueryRow(ctx, `SELECT state FROM lesson_test_sessions WHERE id=$1::uuid`, id).Scan(&got); err != nil || got != want {
			t.Fatalf("session %s state=%q err=%v want %s", id, got, err, want)
		}
	}
}
