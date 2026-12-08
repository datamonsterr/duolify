//go:build integration

package lessontest_test

import (
	"database/sql"
	"fmt"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/datamonsterr/duolify/services/api/migrations"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
)

type kr3CapturedEvent struct {
	name  string
	props map[string]any
}

type kr3EventSink struct {
	mu     sync.Mutex
	events []kr3CapturedEvent
}

func (s *kr3EventSink) Capture(_ string, event string, properties map[string]any) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	copied := map[string]any{}
	for k, v := range properties {
		copied[k] = v
	}
	s.events = append(s.events, kr3CapturedEvent{name: event, props: copied})
	return nil
}

func (s *kr3EventSink) Close() error { return nil }

func (s *kr3EventSink) named(name string) []kr3CapturedEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []kr3CapturedEvent
	for _, e := range s.events {
		if e.name == name {
			out = append(out, e)
		}
	}
	return out
}

func TestTopicSchedulesMigrationUpgradesExistingSchema(t *testing.T) {
	const parentVersion = 20261204045400 // Last migration before KR-3 topic schedules and confidence.
	ctx := t.Context()
	container, err := postgres.Run(ctx, "postgres:18", postgres.WithDatabase("kr3_upgrade"), postgres.WithUsername("fixture"), postgres.WithPassword("test-only"), postgres.BasicWaitStrategies())
	if err != nil {
		t.Fatal(err)
	}
	testcontainers.CleanupContainer(t, container)
	url, err := container.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		t.Fatal(err)
	}
	conn, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("../../migrations"))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, parentVersion); err != nil {
		t.Fatalf("apply parent migrations: %v", err)
	}
	var hasSchedules bool
	if err := conn.QueryRowContext(ctx, `SELECT to_regclass('public.topic_schedules') IS NOT NULL`).Scan(&hasSchedules); err != nil || hasSchedules {
		t.Fatalf("topic_schedules existed before upgrade: %v err=%v", hasSchedules, err)
	}
	if err := migrations.Up(ctx, url); err != nil {
		t.Fatalf("upgrade failed: %v", err)
	}
	if err := conn.QueryRowContext(ctx, `SELECT to_regclass('public.topic_schedules') IS NOT NULL`).Scan(&hasSchedules); err != nil || !hasSchedules {
		t.Fatalf("topic_schedules missing after upgrade: %v err=%v", hasSchedules, err)
	}
}

func TestConfidenceScheduleReviewAndStreakIntegration(t *testing.T) {
	env := setupKR3(t)
	ctx, db, cat, sink, call := env.ctx, env.db, env.cat, env.sink, env.call
	token, owner, currentTime, advanceTime := env.token, env.owner, env.currentTime, env.advanceTime
	seedCourseLesson := env.seedCourseLesson
	_ = cat

	courseA, lessonA := seedCourseLesson("Astronomy", "Moon Lesson", []string{"phases", "tides", "eclipses"})
	courseB, lessonB := seedCourseLesson("Botany", "Roots Lesson", []string{"osmosis", "xylem"})

	// Pass Lesson A (with a "sure" miss -> retry -> "think_so" -> "guess" -> none)
	sc, testOut, raw := call("GET", "/v1/lessons/"+lessonA+"/test", nil, token)
	if sc != 200 {
		t.Fatalf("get test A: %d %s", sc, raw)
	}
	qs := testOut["questions"].([]any)
	q0 := qs[0].(map[string]any)["question_id"].(string)
	q1 := qs[1].(map[string]any)["question_id"].(string)
	q2 := qs[2].(map[string]any)["question_id"].(string)

	// Answer q0 wrong with confidence="sure" -> queues retry
	ac, ans0, araw := call("POST", "/v1/lessons/"+lessonA+"/test/answer", map[string]any{"question_id": q0, "choice_index": 1, "confidence": "sure"}, token)
	if ac != 200 || ans0["correct"] != false || ans0["due_next_day"] != true {
		t.Fatalf("ans0 sure miss: %d %s", ac, araw)
	}
	retryID := ans0["retry_variant"].(map[string]any)["question_id"].(string)

	// Answer q1 right with "think_so", q2 right with "guess", retry right with no confidence (omitted -> "none")
	if ac, _, araw = call("POST", "/v1/lessons/"+lessonA+"/test/answer", map[string]any{"question_id": q1, "choice_index": 0, "confidence": "think_so"}, token); ac != 200 {
		t.Fatalf("ans1: %d %s", ac, araw)
	}
	if ac, _, araw = call("POST", "/v1/lessons/"+lessonA+"/test/answer", map[string]any{"question_id": q2, "choice_index": 0, "confidence": "guess"}, token); ac != 200 {
		t.Fatalf("ans2: %d %s", ac, araw)
	}
	if ac, ansR, araw := call("POST", "/v1/lessons/"+lessonA+"/test/answer", map[string]any{"question_id": retryID, "choice_index": 0}, token); ac != 200 || ansR["passed"] != true {
		t.Fatalf("retry pass: %d %s", ac, araw)
	}

	// Verify confidence stored on lesson_test_answers (test + retry)
	var confRows []string
	rRows, err := db.Pool.Query(ctx, `SELECT confidence FROM lesson_test_answers WHERE learner_id=$1::uuid ORDER BY created_at ASC`, owner)
	if err != nil {
		t.Fatal(err)
	}
	for rRows.Next() {
		var c string
		_ = rRows.Scan(&c)
		confRows = append(confRows, c)
	}
	rRows.Close()
	if strings.Join(confRows, ",") != "sure,think_so,guess,none" {
		t.Fatalf("stored confidences=%v, want [sure think_so guess none]", confRows)
	}

	// The completion (and so the XP event and streak day) is stamped by the service clock,
	// not the database clock: otherwise a run near midnight UTC marks the wrong local day.
	var passedAt time.Time
	if err := db.Pool.QueryRow(ctx, `SELECT passed_at FROM lesson_completion_outbox WHERE learner_id=$1::uuid AND course_id=$2::uuid`, owner, courseA).Scan(&passedAt); err != nil || !passedAt.Equal(currentTime()) {
		t.Fatalf("passed_at=%v want service clock %v (err=%v)", passedAt, currentTime(), err)
	}

	// Verify 3 schedules created for Lesson A, each step=1 due tomorrow (not due today)
	var schedCount int
	if err := db.Pool.QueryRow(ctx, `SELECT count(*) FROM topic_schedules WHERE learner_id=$1::uuid AND course_id=$2::uuid AND step=1 AND successes=0 AND retired_at IS NULL AND due_at > $3`, owner, courseA, currentTime()).Scan(&schedCount); err != nil || schedCount != 3 {
		t.Fatalf("schedCount=%d err=%v", schedCount, err)
	}
	if dc, dout, draw := call("GET", "/v1/review/due", nil, token); dc != 200 || int(dout["due_count"].(float64)) != 0 {
		t.Fatalf("same-day due: %d %s", dc, draw)
	}

	// Also pass Lesson B on day 0
	_, testB, _ := call("GET", "/v1/lessons/"+lessonB+"/test", nil, token)
	for _, item := range testB["questions"].([]any) {
		qid := item.(map[string]any)["question_id"].(string)
		if ac, _, araw := call("POST", "/v1/lessons/"+lessonB+"/test/answer", map[string]any{"question_id": qid, "choice_index": 0}, token); ac != 200 {
			t.Fatalf("pass B: %d %s", ac, araw)
		}
	}

	// Advance to Day 1 (next day) — NO Lesson completed on Day 1!
	advanceTime(24 * time.Hour)

	if dc, dout, draw := call("GET", "/v1/review/due", nil, token); dc != 200 || int(dout["due_count"].(float64)) != 5 {
		t.Fatalf("day 1 due: %d %s", dc, draw)
	}

	// Start Review session: should have <=10 stored questions, <=2 per topic, mixed across Course A & Course B, zero credits spent
	var creditBefore int
	_ = db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid`, owner).Scan(&creditBefore)

	rc, sessOut, sessRaw := call("POST", "/v1/review/sessions", nil, token)
	if rc != 200 || strings.Contains(sessRaw, "answer_index") || strings.Contains(sessRaw, "explanation") {
		t.Fatalf("start review: %d %s", rc, sessRaw)
	}
	sessionID := sessOut["session_id"].(string)
	revQs := sessOut["questions"].([]any)
	if len(revQs) == 0 || len(revQs) > 10 {
		t.Fatalf("review question count=%d", len(revQs))
	}
	seenCourses := map[string]bool{}
	perTopic := map[string]int{}
	for _, rawQ := range revQs {
		qm := rawQ.(map[string]any)
		seenCourses[qm["course_id"].(string)] = true
		perTopic[qm["topic_id"].(string)]++
	}
	if !seenCourses[courseA] || !seenCourses[courseB] {
		t.Fatalf("expected mixed courses in review, got %v", seenCourses)
	}
	for topic, n := range perTopic {
		if n > 2 {
			t.Fatalf("topic %s had %d > 2 questions", topic, n)
		}
	}

	// Answer all review questions correctly on Day 1 (first-try correct -> step 1 -> 3, successes 1)
	// First check streak before completing review: today_done should be false!
	_, stBefore, _ := call("GET", "/v1/gamification/streak", nil, token)
	if stBefore["today_done"] != false {
		t.Fatalf("expected today_done=false before completing review, got %v", stBefore["today_done"])
	}

	for idx, rawQ := range revQs {
		qm := rawQ.(map[string]any)
		qid := qm["question_id"].(string)
		// Look up authoritative answer_index from review_sessions for test submission
		var ansIdx int
		if err := db.Pool.QueryRow(ctx, `SELECT (elem->>'answer_index')::int FROM review_sessions, jsonb_array_elements(questions) elem WHERE id=$1::uuid AND elem->>'question_id'=$2`, sessionID, qid).Scan(&ansIdx); err != nil {
			t.Fatal(err)
		}
		conf := "sure"
		if idx%2 == 1 {
			conf = "think_so"
		}
		ac, aOut, aRaw := call("POST", "/v1/review/sessions/"+sessionID+"/answer", map[string]any{"question_id": qid, "choice_index": ansIdx, "confidence": conf}, token)
		if ac != 200 || aOut["correct"] != true {
			t.Fatalf("review answer %d: %d %s", idx, ac, aRaw)
		}
		if idx == len(revQs)-1 && (aOut["completed"] != true || aOut["streak_counted"] != true) {
			t.Fatalf("expected completion & streak_counted on final answer: %s", aRaw)
		}
	}

	var creditAfter int
	_ = db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs WHERE learner_id=$1::uuid`, owner).Scan(&creditAfter)
	if creditAfter != creditBefore {
		t.Fatalf("review spent credits: before=%d after=%d", creditBefore, creditAfter)
	}

	// Streak on Day 1 is now done and current_days incremented without any Lesson on Day 1!
	_, stAfter, stRaw := call("GET", "/v1/gamification/streak", nil, token)
	if stAfter["today_done"] != true || int(stAfter["current_days"].(float64)) != 2 {
		t.Fatalf("expected streak today_done=true & current_days=2 after review, got %s", stRaw)
	}

	// Topics advanced to step=3, successes=1
	var step3Count int
	if err := db.Pool.QueryRow(ctx, `SELECT count(*) FROM topic_schedules WHERE learner_id=$1::uuid AND step=3 AND successes=1 AND retired_at IS NULL`, owner).Scan(&step3Count); err != nil || step3Count != 5 {
		t.Fatalf("step3Count=%d err=%v", step3Count, err)
	}

	// Advance +3 days (Day 4): miss "phases" with "sure" -> resets to step=1, successes=0, due +1d; get others right -> step=7, successes=2
	advanceTime(3 * 24 * time.Hour)
	rc, sess2Out, sess2Raw := call("POST", "/v1/review/sessions", nil, token)
	if rc != 200 {
		t.Fatalf("day 4 review: %d %s", rc, sess2Raw)
	}
	sess2ID := sess2Out["session_id"].(string)
	for _, rawQ := range sess2Out["questions"].([]any) {
		qm := rawQ.(map[string]any)
		qid := qm["question_id"].(string)
		topic := qm["topic_id"].(string)
		var ansIdx int
		_ = db.Pool.QueryRow(ctx, `SELECT (elem->>'answer_index')::int FROM review_sessions, jsonb_array_elements(questions) elem WHERE id=$1::uuid AND elem->>'question_id'=$2`, sess2ID, qid).Scan(&ansIdx)
		choice := ansIdx
		conf := "think_so"
		if topic == "phases" {
			choice = 1 - ansIdx
			conf = "sure"
		}
		if ac, _, aRaw := call("POST", "/v1/review/sessions/"+sess2ID+"/answer", map[string]any{"question_id": qid, "choice_index": choice, "confidence": conf}, token); ac != 200 {
			t.Fatalf("day 4 answer: %d %s", ac, aRaw)
		}
	}

	var phasesStep, phasesSuccesses int
	if err := db.Pool.QueryRow(ctx, `SELECT step, successes FROM topic_schedules WHERE learner_id=$1::uuid AND topic_id='phases'`, owner).Scan(&phasesStep, &phasesSuccesses); err != nil || phasesStep != 1 || phasesSuccesses != 0 {
		t.Fatalf("phases after miss: step=%d successes=%d err=%v", phasesStep, phasesSuccesses, err)
	}

	// Advance +7 days (Day 11): third consecutive first-try correct session for "tides" -> step=21, successes=3, retired_at IS NOT NULL!
	advanceTime(7 * 24 * time.Hour)
	_, sess3Out, _ := call("POST", "/v1/review/sessions", nil, token)
	sess3ID := sess3Out["session_id"].(string)
	for _, rawQ := range sess3Out["questions"].([]any) {
		qm := rawQ.(map[string]any)
		qid := qm["question_id"].(string)
		var ansIdx int
		_ = db.Pool.QueryRow(ctx, `SELECT (elem->>'answer_index')::int FROM review_sessions, jsonb_array_elements(questions) elem WHERE id=$1::uuid AND elem->>'question_id'=$2`, sess3ID, qid).Scan(&ansIdx)
		if ac, _, aRaw := call("POST", "/v1/review/sessions/"+sess3ID+"/answer", map[string]any{"question_id": qid, "choice_index": ansIdx, "confidence": "sure"}, token); ac != 200 {
			t.Fatalf("day 11 answer: %d %s", ac, aRaw)
		}
	}

	var retiredAt *time.Time
	var tidesStep, tidesSuccesses int
	if err := db.Pool.QueryRow(ctx, `SELECT step, successes, retired_at FROM topic_schedules WHERE learner_id=$1::uuid AND topic_id='tides'`, owner).Scan(&tidesStep, &tidesSuccesses, &retiredAt); err != nil || tidesStep != 21 || tidesSuccesses != 3 || retiredAt == nil {
		t.Fatalf("tides after 3 sessions: step=%d successes=%d retired=%v err=%v", tidesStep, tidesSuccesses, retiredAt, err)
	}

	// Check analytics emitted without learner text
	if len(sink.named("confidence_tapped")) == 0 || len(sink.named("review_started")) == 0 || len(sink.named("review_completed")) == 0 {
		t.Fatalf("missing analytics: conf=%d start=%d comp=%d", len(sink.named("confidence_tapped")), len(sink.named("review_started")), len(sink.named("review_completed")))
	}
	for _, ev := range sink.named("review_completed") {
		if ev.props["due_count"] == nil || ev.props["answered"] == nil || ev.props["correct"] == nil {
			t.Fatalf("review_completed missing fields: %+v", ev.props)
		}
		if strings.Contains(fmt.Sprint(ev.props), "Variant") || strings.Contains(fmt.Sprint(ev.props), "Correct Choice") {
			t.Fatalf("analytics leaked question text: %+v", ev.props)
		}
	}
}
