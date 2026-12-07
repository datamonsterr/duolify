//go:build integration

package lessontest_test

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

// passLesson answers every question of the lesson test correctly with no confidence tap.
func (e *kr3Env) passLesson(t *testing.T, lessonID string) {
	t.Helper()
	code, out, raw := e.call("GET", "/v1/lessons/"+lessonID+"/test", nil, e.token)
	if code != 200 {
		t.Fatalf("get test: %d %s", code, raw)
	}
	for _, item := range out["questions"].([]any) {
		qid := item.(map[string]any)["question_id"].(string)
		if ac, _, araw := e.call("POST", "/v1/lessons/"+lessonID+"/test/answer", map[string]any{"question_id": qid, "choice_index": 0}, e.token); ac != 200 {
			t.Fatalf("pass lesson: %d %s", ac, araw)
		}
	}
}

func (e *kr3Env) answerKey(t *testing.T, sessionID, qid string) int {
	t.Helper()
	var idx int
	if err := e.db.Pool.QueryRow(e.ctx, `SELECT (elem->>'answer_index')::int FROM review_sessions, jsonb_array_elements(questions) elem WHERE id=$1::uuid AND elem->>'question_id'=$2`, sessionID, qid).Scan(&idx); err != nil {
		t.Fatal(err)
	}
	return idx
}

func (e *kr3Env) setVariants(t *testing.T, lessonID, topic string, n int) {
	t.Helper()
	var variants []map[string]any
	for i := 1; i <= n; i++ {
		variants = append(variants, map[string]any{"question_id": topic + "-v" + string(rune('0'+i)), "topic_id": topic, "variant_of": "q", "prompt": "Variant " + string(rune('0'+i)) + " for " + topic, "choices": []string{"Right", "Wrong"}, "answer_index": 0, "explanation": "Because."})
	}
	raw, _ := json.Marshal(variants)
	if _, err := e.db.Pool.Exec(e.ctx, `UPDATE lesson_retry_pools SET variants=$3 WHERE lesson_stub_id=$1::uuid AND topic_id=$2`, lessonID, topic, raw); err != nil {
		t.Fatal(err)
	}
}

func TestReviewRotatesVariantsAcrossSessions(t *testing.T) {
	e := setupKR3(t)
	_, lesson := e.seedCourseLesson("Astronomy", "Moon", []string{"phases"})
	e.setVariants(t, lesson, "phases", 3)
	e.passLesson(t, lesson)

	seen := map[string]int{}
	for day := 0; day < 3; day++ {
		e.advanceTime(24 * time.Hour)
		code, out, raw := e.call("POST", "/v1/review/sessions", nil, e.token)
		if code != 200 || out["session_id"] == nil {
			t.Fatalf("day %d start: %d %s", day, code, raw)
		}
		sid := out["session_id"].(string)
		for _, rq := range out["questions"].([]any) {
			q := rq.(map[string]any)
			seen[q["prompt"].(string)]++
			qid := q["question_id"].(string)
			if ac, _, araw := e.call("POST", "/v1/review/sessions/"+sid+"/answer", map[string]any{"question_id": qid, "choice_index": e.answerKey(t, sid, qid)}, e.token); ac != 200 {
				t.Fatalf("answer: %d %s", ac, araw)
			}
		}
		// Make the topic due again tomorrow regardless of the step reached.
		if _, err := e.db.Pool.Exec(e.ctx, `UPDATE topic_schedules SET due_at=$1, retired_at=NULL WHERE learner_id=$2::uuid`, e.currentTime().Add(time.Hour), e.owner); err != nil {
			t.Fatal(err)
		}
	}
	if len(seen) != 3 {
		t.Fatalf("expected all 3 variants to be served over 3 sessions, got %v", seen)
	}
}

func TestLessonSureMissWithoutScheduleUpsertsNextDaySchedule(t *testing.T) {
	e := setupKR3(t)
	course, lesson := e.seedCourseLesson("Astronomy", "Moon", []string{"phases"})
	_, out, _ := e.call("GET", "/v1/lessons/"+lesson+"/test", nil, e.token)
	qid := out["questions"].([]any)[0].(map[string]any)["question_id"].(string)
	code, ans, raw := e.call("POST", "/v1/lessons/"+lesson+"/test/answer", map[string]any{"question_id": qid, "choice_index": 1, "confidence": "sure"}, e.token)
	if code != 200 || ans["due_next_day"] != true {
		t.Fatalf("sure miss: %d %s", code, raw)
	}
	var step int
	var due time.Time
	if err := e.db.Pool.QueryRow(e.ctx, `SELECT step, due_at FROM topic_schedules WHERE learner_id=$1::uuid AND course_id=$2::uuid AND topic_id='phases'`, e.owner, course).Scan(&step, &due); err != nil {
		t.Fatalf("schedule row missing: %v", err)
	}
	if step != 1 || !due.Equal(time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("step=%d due=%v", step, due)
	}
}

func TestLessonReplanKeepsSchedulesAndHistory(t *testing.T) {
	e := setupKR3(t)
	_, lesson := e.seedCourseLesson("Astronomy", "Moon", []string{"phases"})
	e.passLesson(t, lesson)
	e.advanceTime(24 * time.Hour)
	_, out, _ := e.call("POST", "/v1/review/sessions", nil, e.token)
	sid := out["session_id"].(string)
	q := out["questions"].([]any)[0].(map[string]any)
	qid := q["question_id"].(string)
	if ac, _, raw := e.call("POST", "/v1/review/sessions/"+sid+"/answer", map[string]any{"question_id": qid, "choice_index": e.answerKey(t, sid, qid)}, e.token); ac != 200 {
		t.Fatalf("answer: %d %s", ac, raw)
	}
	if _, err := e.db.Pool.Exec(e.ctx, `DELETE FROM course_lesson_stubs WHERE id=$1::uuid`, lesson); err != nil {
		t.Fatal(err)
	}
	var schedules, answers int
	if err := e.db.Pool.QueryRow(e.ctx, `SELECT (SELECT count(*) FROM topic_schedules WHERE learner_id=$1::uuid AND lesson_stub_id IS NULL), (SELECT count(*) FROM review_answers WHERE learner_id=$1::uuid AND lesson_stub_id IS NULL)`, e.owner).Scan(&schedules, &answers); err != nil {
		t.Fatal(err)
	}
	if schedules != 1 || answers < 1 {
		t.Fatalf("replan removed schedules=%d answers=%d", schedules, answers)
	}
}

func TestReviewOperationKeyReplayWithDifferentQuestionConflicts(t *testing.T) {
	e := setupKR3(t)
	_, lesson := e.seedCourseLesson("Astronomy", "Moon", []string{"phases", "tides"})
	e.passLesson(t, lesson)
	e.advanceTime(24 * time.Hour)
	_, out, _ := e.call("POST", "/v1/review/sessions", nil, e.token)
	sid := out["session_id"].(string)
	qs := out["questions"].([]any)
	q0 := qs[0].(map[string]any)["question_id"].(string)
	q1 := qs[1].(map[string]any)["question_id"].(string)
	if ac, _, raw := e.call("POST", "/v1/review/sessions/"+sid+"/answer", map[string]any{"question_id": q0, "choice_index": e.answerKey(t, sid, q0), "operation_key": "op-replay-1"}, e.token); ac != 200 {
		t.Fatalf("first: %d %s", ac, raw)
	}
	ac, _, raw := e.call("POST", "/v1/review/sessions/"+sid+"/answer", map[string]any{"question_id": q1, "choice_index": e.answerKey(t, sid, q1), "operation_key": "op-replay-1"}, e.token)
	if ac != 409 {
		t.Fatalf("replayed key with other question: %d %s", ac, raw)
	}
}

func TestBlankTopicCreatesNoSchedule(t *testing.T) {
	e := setupKR3(t)
	course, lesson := e.seedCourseLesson("Astronomy", "Moon", []string{"phases"})
	if _, err := e.db.Pool.Exec(e.ctx, `INSERT INTO lesson_questions(lesson_stub_id,learner_id,topic_id,position,prompt,choices,answer_index,explanation) VALUES($1::uuid,$2::uuid,'  ',5,'Blank topic','["A","B"]'::jsonb,0,'x')`, lesson, e.owner); err != nil {
		t.Fatal(err)
	}
	e.passLesson(t, lesson)
	var blank, total int
	if err := e.db.Pool.QueryRow(e.ctx, `SELECT count(*) FILTER (WHERE topic_id LIKE 'topic\_%' OR trim(topic_id)=''), count(*) FROM topic_schedules WHERE learner_id=$1::uuid AND course_id=$2::uuid`, e.owner, course).Scan(&blank, &total); err != nil {
		t.Fatal(err)
	}
	if blank != 0 || total != 1 {
		t.Fatalf("blank=%d total=%d", blank, total)
	}
}

func TestReviewStreakUsesCompletionLocalDate(t *testing.T) {
	e := setupKR3(t)
	_, lesson := e.seedCourseLesson("Astronomy", "Moon", []string{"phases"})
	e.passLesson(t, lesson)
	e.advanceTime(32*time.Hour + 50*time.Minute) // Dec 8 23:50 UTC
	_, out, raw := e.call("POST", "/v1/review/sessions", nil, e.token)
	if out["session_id"] == nil {
		t.Fatalf("no session: %s", raw)
	}
	sid := out["session_id"].(string)
	e.advanceTime(20 * time.Minute) // Dec 9 00:10 UTC
	for _, rq := range out["questions"].([]any) {
		qid := rq.(map[string]any)["question_id"].(string)
		if ac, _, araw := e.call("POST", "/v1/review/sessions/"+sid+"/answer", map[string]any{"question_id": qid, "choice_index": e.answerKey(t, sid, qid)}, e.token); ac != 200 {
			t.Fatalf("answer: %d %s", ac, araw)
		}
	}
	var d string
	if err := e.db.Pool.QueryRow(e.ctx, `SELECT local_date::text FROM review_sessions WHERE id=$1::uuid`, sid).Scan(&d); err != nil {
		t.Fatal(err)
	}
	if d != "2026-12-09" || strings.Contains(d, "12-08") {
		t.Fatalf("local_date=%s want completion date 2026-12-09", d)
	}
}
