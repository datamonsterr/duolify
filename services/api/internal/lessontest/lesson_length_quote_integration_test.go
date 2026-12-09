//go:build integration

package lessontest_test

import (
	"testing"

	"github.com/datamonsterr/duolify/services/api/internal/lessontest"
)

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

func TestLessonLengthFlagOffUsesMediumForNewQuotesEstimateAndPrepare(t *testing.T) {
	f := newReviewFixtureWithLessonLengthDisabled(t, true)
	ctx := t.Context()
	activateLengthPrices(t, f, `{"medium":150,"long":200}`)
	if _, err := f.db.Pool.Exec(ctx, `UPDATE courses SET lesson_length='long' WHERE id=$1::uuid`, f.course); err != nil {
		t.Fatal(err)
	}
	courseCode, courseQuote, raw := f.call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "course_id": f.course, "narration_characters": 100}, f.token)
	if courseCode != 200 && courseCode != 201 {
		t.Fatalf("course quote: %d %s", courseCode, raw)
	}
	input, _ := courseQuote["input"].(map[string]any)
	if input["lesson_length"] != "medium" || courseQuote["content_ceiling"] != float64(150) {
		t.Fatalf("disabled Course quote must bind the medium price: %s", raw)
	}
	freeCode, freeQuote, raw := f.call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "narration_characters": 100}, f.token)
	if freeCode != 200 && freeCode != 201 {
		t.Fatalf("course-less quote: %d %s", freeCode, raw)
	}
	freeInput, _ := freeQuote["input"].(map[string]any)
	if freeInput["lesson_length"] != "medium" || freeQuote["content_ceiling"] != float64(150) {
		t.Fatalf("disabled course-less quote must bind the medium price: %s", raw)
	}
	estimateCode, estimate, raw := f.call("GET", "/v1/courses/"+f.course+"/lesson-estimate", nil, f.token)
	if estimateCode != 200 || estimate["lesson_length"] != "medium" || estimate["content_credits"] != float64(150) {
		t.Fatalf("disabled estimate: %d %s", estimateCode, raw)
	}
	freeEstimateCode, freeEstimate, raw := f.call("GET", "/v1/lesson-estimate?lesson_length=long&narration=false", nil, f.token)
	if freeEstimateCode != 200 || freeEstimate["lesson_length"] != "medium" || freeEstimate["content_credits"] != float64(150) {
		t.Fatalf("disabled course-less estimate: %d %s", freeEstimateCode, raw)
	}
	if code, _, raw := f.call("POST", "/v1/quotes/"+courseQuote["id"].(string)+"/accept", nil, f.token); code != 200 {
		t.Fatalf("accept: %d %s", code, raw)
	}
	code, queued, raw := f.call("POST", "/v1/lessons/"+f.lesson+"/prepare", map[string]any{"quote_id": courseQuote["id"]}, f.token)
	if code != 202 {
		t.Fatalf("prepare with disabled flag: %d %s", code, raw)
	}
	if err := f.service.RunLessonGeneration(ctx, queued["id"].(string)); err != nil {
		t.Fatal(err)
	}
	if got := f.engine.request.GetLessonLength(); got != "medium" {
		t.Fatalf("disabled generation length %q, want medium", got)
	}
}

func TestAcceptedBoundLengthPreparedAfterRolloutOffKeepsAuthorizedLength(t *testing.T) {
	f := newReviewFixture(t)
	ctx := t.Context()
	if _, err := f.db.Pool.Exec(ctx, `UPDATE courses SET lesson_length='long' WHERE id=$1::uuid`, f.course); err != nil {
		t.Fatal(err)
	}
	code, quote, raw := f.call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "course_id": f.course}, f.token)
	if code != 200 && code != 201 {
		t.Fatalf("quote: %d %s", code, raw)
	}
	if input := quote["input"].(map[string]any); input["lesson_length"] != "long" {
		t.Fatalf("enabled quote did not bind long: %s", raw)
	}
	if code, _, raw = f.call("POST", "/v1/quotes/"+quote["id"].(string)+"/accept", nil, f.token); code != 200 {
		t.Fatalf("accept: %d %s", code, raw)
	}
	offOptions := f.serviceOptions
	offOptions.LessonLengthDisabled = true
	offWorker := lessontest.New(offOptions)
	queued, err := offWorker.Prepare(ctx, f.owner, f.lesson, quote["id"].(string), nil)
	if err != nil {
		t.Fatalf("prepare accepted bound quote after rollout-off: %v", err)
	}
	if _, err := f.db.Pool.Exec(ctx, `UPDATE courses SET lesson_length='medium' WHERE id=$1::uuid`, f.course); err != nil {
		t.Fatal(err)
	}
	if err := offWorker.RunLessonGeneration(ctx, queued); err != nil {
		t.Fatal(err)
	}
	if got := f.engine.request.GetLessonLength(); got != "long" {
		t.Fatalf("worker changed authorized lesson length to %q, want long", got)
	}
}

func TestLegacyCourselessQuotePriceChangeBetweenPrepareAndWorkerFailsBeforeReservation(t *testing.T) {
	f := newReviewFixture(t)
	ctx := t.Context()
	activateLengthPrices(t, f, `{"medium":150,"long":200}`)
	code, quote, raw := f.call("POST", "/v1/quotes", map[string]any{"action": "lesson_content", "narration_characters": 100}, f.token)
	if code != 200 && code != 201 {
		t.Fatalf("legacy course-less quote: %d %s", code, raw)
	}
	input, _ := quote["input"].(map[string]any)
	if input["lesson_length"] != nil || quote["content_ceiling"] != float64(150) {
		t.Fatalf("expected unbound medium-priced quote: %s", raw)
	}
	if code, _, raw = f.call("POST", "/v1/quotes/"+quote["id"].(string)+"/accept", nil, f.token); code != 200 {
		t.Fatalf("accept: %d %s", code, raw)
	}
	code, queued, raw := f.call("POST", "/v1/lessons/"+f.lesson+"/prepare", map[string]any{"quote_id": quote["id"]}, f.token)
	if code != 202 {
		t.Fatalf("prepare at medium price: %d %s", code, raw)
	}
	var creditJobsBefore int
	if err := f.db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs`).Scan(&creditJobsBefore); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `UPDATE courses SET lesson_length='long' WHERE id=$1::uuid`, f.course); err != nil {
		t.Fatal(err)
	}
	if err := f.service.RunLessonGeneration(ctx, queued["id"].(string)); err == nil {
		t.Fatal("legacy quote priced for medium generated a long lesson")
	}
	if f.engine.request != nil {
		t.Fatal("engine was called before the legacy quote price was revalidated")
	}
	var state, errorCode, reservationID string
	if err := f.db.Pool.QueryRow(ctx, `SELECT state,error_code,COALESCE(reservation_id::text,'') FROM lesson_generations WHERE id=$1::uuid`, queued["id"]).Scan(&state, &errorCode, &reservationID); err != nil {
		t.Fatal(err)
	}
	if state != "failed" || errorCode != "quote_price_mismatch" || reservationID != "" {
		t.Fatalf("mismatch cleanup: state=%s error=%s reservation=%s", state, errorCode, reservationID)
	}
	var creditJobsAfter int
	if err := f.db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs`).Scan(&creditJobsAfter); err != nil || creditJobsAfter != creditJobsBefore {
		t.Fatalf("legacy price mismatch created credit jobs: before=%d after=%d err=%v", creditJobsBefore, creditJobsAfter, err)
	}
}

func TestMalformedPersistedLessonQuoteFailsTerminallyBeforeReservation(t *testing.T) {
	f := newReviewFixture(t)
	ctx := t.Context()
	var version, quoteID, generationID string
	if err := f.db.Pool.QueryRow(ctx, `SELECT version FROM pricing_versions WHERE approved AND effective_from<=now() AND EXISTS(SELECT 1 FROM pricing_activation_events a WHERE a.version=pricing_versions.version) ORDER BY effective_from DESC LIMIT 1`).Scan(&version); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Pool.QueryRow(ctx, `INSERT INTO pricing_quotes(learner_id,owner_reference,pricing_version,snapshot,created_at,expires_at) VALUES($1::uuid,'malformed-fixture',$2,'{"action":42}',now(),now()+interval '5 minutes') RETURNING id::text`, f.owner, version).Scan(&quoteID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_quote_consents(quote_id) VALUES($1::uuid)`, quoteID); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `UPDATE course_lesson_stubs SET status='generating' WHERE id=$1::uuid`, f.lesson); err != nil {
		t.Fatal(err)
	}
	if err := f.db.Pool.QueryRow(ctx, `INSERT INTO lesson_generations(learner_id,course_id,lesson_id,quote_id,state) VALUES($1::uuid,$2::uuid,$3::uuid,$4::uuid,'queued') RETURNING id::text`, f.owner, f.course, f.lesson, quoteID).Scan(&generationID); err != nil {
		t.Fatal(err)
	}
	var creditJobsBefore, creditJobsAfter int
	if err := f.db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs`).Scan(&creditJobsBefore); err != nil {
		t.Fatal(err)
	}
	if err := f.service.RunLessonGeneration(ctx, generationID); err == nil {
		t.Fatal("malformed persisted quote remained retryable")
	}
	if f.engine.request != nil {
		t.Fatal("engine was called with a malformed persisted quote")
	}
	var state, errorCode, reservationID string
	if err := f.db.Pool.QueryRow(ctx, `SELECT state,COALESCE(error_code,''),COALESCE(reservation_id::text,'') FROM lesson_generations WHERE id=$1::uuid`, generationID).Scan(&state, &errorCode, &reservationID); err != nil {
		t.Fatal(err)
	}
	if state != "failed" || errorCode != "quote_unavailable" || reservationID != "" {
		t.Fatalf("malformed quote state=%s error=%s reservation=%s", state, errorCode, reservationID)
	}
	if err := f.db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs`).Scan(&creditJobsAfter); err != nil || creditJobsAfter != creditJobsBefore {
		t.Fatalf("malformed quote created credit jobs: before=%d after=%d err=%v", creditJobsBefore, creditJobsAfter, err)
	}
	if err := f.service.RunLessonGeneration(ctx, generationID); err != nil {
		t.Fatalf("terminal failure retried instead of remaining terminal: %v", err)
	}
}

func activateLengthPrices(t *testing.T, f *reviewFixture, byLength string) {
	t.Helper()
	ctx := t.Context()
	const version = "test-distinct-lesson-length-prices"
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_versions(version,effective_from,approved,config) SELECT $1,now(),true,jsonb_set(jsonb_set(jsonb_set(config,'{version}',to_jsonb($1::text)),'{effective_from}',to_jsonb(now())),'{lesson_content_by_length}',$2::jsonb) FROM pricing_versions WHERE approved ORDER BY effective_from DESC LIMIT 1`, version, byLength); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_quote_policies(version,policy) SELECT $1,policy FROM pricing_quote_policies WHERE version=(SELECT version FROM pricing_versions WHERE version<>$1 AND approved ORDER BY effective_from DESC LIMIT 1)`, version); err != nil {
		t.Fatal(err)
	}
	if _, err := f.db.Pool.Exec(ctx, `INSERT INTO pricing_activation_events(version) VALUES($1)`, version); err != nil {
		t.Fatal(err)
	}
}
