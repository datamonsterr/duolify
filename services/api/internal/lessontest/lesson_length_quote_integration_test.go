//go:build integration

package lessontest_test

import "testing"

// An older app build quotes lesson_content without a course_id. On a Course seeded short, that
// quote must still prepare and the Lesson must be generated at the Course length.
func TestCourselessQuoteOnAShortCoursePreparesAndGeneratesAtCourseLength(t *testing.T) {
	f := newReviewFixture(t)
	ctx := t.Context()
	if _, err := f.db.Pool.Exec(ctx, `UPDATE courses SET lesson_length='short' WHERE id=$1::uuid`, f.course); err != nil {
		t.Fatal(err)
	}
	id := f.prepare(t)
	if err := f.service.RunLessonGeneration(ctx, id); err != nil {
		t.Fatal(err)
	}
	if got := f.engine.request.GetLessonLength(); got != "short" {
		t.Fatalf("generated at %q, want short", got)
	}
}

// A pricing version prices medium at 200. A quote taken without a course_id is priced as medium
// (200, never the plain 140), and a stale quote that carries the plain price cannot prepare a
// medium Course.
func TestCourselessQuoteIsNotPreparedBelowTheMediumPrice(t *testing.T) {
	f := newReviewFixture(t)
	ctx := t.Context()
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_versions(version,effective_from,approved,config) SELECT 'test-medium-200',now()-interval '1 second',true,jsonb_set(jsonb_set(jsonb_set(config,'{version}','"test-medium-200"'),'{effective_from}',to_jsonb(now()-interval '1 second')),'{lesson_content_by_length}','{"medium":200}') FROM pricing_versions WHERE approved ORDER BY effective_from DESC LIMIT 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_quote_policies(version,policy) SELECT 'test-medium-200',policy FROM pricing_quote_policies WHERE version=(SELECT version FROM pricing_versions WHERE version<>'test-medium-200' AND approved ORDER BY effective_from DESC LIMIT 1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_activation_events(version) VALUES('test-medium-200')`); err != nil {
		t.Fatal(err)
	}
	code, out, raw := f.call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "narration_characters": 100}, f.token)
	if code != 200 && code != 201 {
		t.Fatalf("quote: %d %s", code, raw)
	}
	if out["pricing_version"] != "test-medium-200" || out["content_ceiling"] != float64(200) {
		t.Fatalf("course-less quote not priced as medium 200: %s", raw)
	}
	// A quote left over from the plain price (140) must not prepare the medium Course.
	var stale string
	if err := f.db.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at) SELECT learner_id,owner_reference,pricing_version,jsonb_set(jsonb_set(snapshot,'{content_ceiling}','140'),'{content_minimum}','140'),created_at,expires_at FROM pricing_quotes WHERE id=$1::uuid RETURNING id::text`, out["id"]).Scan(&stale); err != nil {
		t.Fatal(err)
	}
	if code, _, raw = f.call("POST", "/v1/quotes/"+stale+"/accept", nil, f.token); code != 200 {
		t.Fatalf("accept: %d %s", code, raw)
	}
	if code, _, raw = f.call("POST", "/v1/lessons/"+f.lesson+"/prepare", map[string]any{"quote_id": stale}, f.token); code != 409 {
		t.Fatalf("stale 140 quote prepared a 200 Lesson: %d %s", code, raw)
	}
}
