package e2e

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/engine"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/lessontest"
	"github.com/datamonsterr/duolify/services/api/internal/player/playerfixture"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
	"google.golang.org/grpc"
	"google.golang.org/protobuf/proto"
)

// lengthEngine is a mock Engine that honours the requested lesson length: 3, 5 or 8 Slides.
type lengthEngine struct {
	coursePlannerEngine
}

func (e *lengthEngine) GenerateLesson(req *enginev1.GenerateLessonRequest, stream grpc.ServerStreamingServer[enginev1.GenerateLessonEvent]) error {
	e.requests <- req
	lesson, attempts, err := (publicationEngine{}).GenerateLesson(stream.Context(), req)
	if err != nil {
		return err
	}
	slides := map[string]int{"short": 3, "": 5, "medium": 5, "long": 8}[req.GetLessonLength()]
	template := lesson.Slides[0]
	lesson.Slides = nil
	for i := range slides {
		slide := proto.CloneOf(template)
		slide.SlideId = fmt.Sprintf("generated-sky-%d", i)
		lesson.Slides = append(lesson.Slides, slide)
	}
	for _, attempt := range attempts {
		if err := stream.Send(&enginev1.GenerateLessonEvent{Event: &enginev1.GenerateLessonEvent_Attempt{Attempt: attempt}}); err != nil {
			return err
		}
	}
	return stream.Send(&enginev1.GenerateLessonEvent{Event: &enginev1.GenerateLessonEvent_Lesson{Lesson: lesson}})
}

func TestLessonLengthFromBriefDrivesEstimateAndNextLesson(t *testing.T) {
	auth, access, db := signedInDatabase(t)
	claims, err := auth.ParseAccess(access)
	if err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	if err := worker.Migrate(ctx, db.Pool, logger); err != nil {
		t.Fatal(err)
	}
	catalogue, err := pricing.Load(ctx, db.Queries)
	if err != nil {
		t.Fatal(err)
	}
	cfg := catalogue.Config()
	if _, err := db.Pool.Exec(ctx, `INSERT INTO credit_entries(learner_id,amount,kind,reference,pricing_version) VALUES($1,5000,'purchase','lesson-length-e2e',$2)`, claims.Subject, cfg.Version); err != nil {
		t.Fatal(err)
	}
	backend := grpc.NewServer()
	mock := &lengthEngine{coursePlannerEngine{requests: make(chan *enginev1.GenerateLessonRequest, 4)}}
	enginev1.RegisterEngineServiceServer(backend, mock)
	listener, err := new(net.ListenConfig).Listen(ctx, "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	go func() { _ = backend.Serve(listener) }()
	t.Cleanup(backend.Stop)
	client, err := engine.New("http://"+listener.Addr().String(), 2*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = client.Close() })
	financial := credits.NewServiceWithCatalogue(db.Pool, nil, catalogue, nil)
	creation := courses.New(courses.Options{Pool: db.Pool, OutlineEngine: client, Financial: financial})
	lessons := lessontest.New(lessontest.Options{
		Pool: db.Pool, Engine: client, Financial: financial, AssetOrigin: playerfixture.AssetOrigin,
		Objects: &publicationObjects{docs: map[string][]byte{}},
	})
	server := httptest.NewServer(httpapi.NewWithLessonTest(httpapi.Dependencies{
		Accounts: auth, CourseBrief: creation, Quotes: pricing.NewQuotes(db.Pool), Credits: financial, LessonTestTracerEnabled: true,
	}, lessons, logger))
	t.Cleanup(server.Close)
	call := func(method, path string, body any, want int) map[string]any {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		req, err := http.NewRequestWithContext(ctx, method, server.URL+path, bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+access)
		req.Header.Set("Content-Type", "application/json")
		resp, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = resp.Body.Close() }()
		raw, err = io.ReadAll(resp.Body)
		if err != nil || resp.StatusCode != want {
			t.Fatalf("%s %s: %d %s (%v)", method, path, resp.StatusCode, raw, err)
		}
		var out map[string]any
		_ = json.Unmarshal(raw, &out)
		return out
	}
	post := http.MethodPost
	brief := call(post, "/v1/course-brief/confirm", json.RawMessage(`{"confirmed":true,"brief":{"topic":"Moon","lesson_length":"5 minutes"}}`), 201)
	draft := call(post, "/v1/outline-drafts", map[string]any{
		"brief_revision": brief["id"],
		"outline": json.RawMessage(`[{"id":"moon","title":"Moon","lessons":[
			{"id":"phases","title":"Phases","goal":"Explain phases"},
			{"id":"eclipses","title":"Eclipses","goal":"Compare eclipses"}
		]}]`),
	}, 201)
	draftID := draft["id"].(string)
	call(post, "/v1/outline-drafts/"+draftID+"/confirm", map[string]int{"expected_revision": 1}, 200)
	in := map[string]any{"draft_id": draftID, "expected_revision": 1}
	quote := call(post, "/v1/course-creations/quote", in, 201)["id"].(string)
	call(post, "/v1/quotes/"+quote+"/accept", struct{}{}, 200)
	in["quote_id"] = quote
	creationID := call(post, "/v1/course-creations", in, 202)["id"].(string)
	if err := creation.RunCreation(ctx, creationID); err != nil {
		t.Fatal(err)
	}
	courseID := call(http.MethodGet, "/v1/course-creations/"+creationID, nil, 200)["course_id"].(string)
	var stored string
	if err := db.Pool.QueryRow(ctx, `SELECT lesson_length FROM courses WHERE id=$1`, courseID).Scan(&stored); err != nil || stored != "short" {
		t.Fatalf("brief length seeded as %q (%v)", stored, err)
	}

	var jobsBefore int
	if err := db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs`).Scan(&jobsBefore); err != nil {
		t.Fatal(err)
	}

	// Course settings: the estimate for the current length and narration setting.
	estimatePath := "/v1/courses/" + courseID + "/lesson-estimate"
	short := call(http.MethodGet, estimatePath, nil, 200)
	if short["lesson_length"] != "short" || short["credits"] != float64(cfg.LessonContentCredits("short"))+short["narration_credits"].(float64) || short["credits"].(float64) <= 0 {
		t.Fatalf("short estimate: %v", short)
	}

	// A quote taken for `short` goes stale when the Learner picks `long`.
	var firstID string
	if err := db.Pool.QueryRow(ctx, `SELECT l.id::text FROM course_lesson_stubs l JOIN course_units u ON u.id=l.unit_id WHERE u.course_id=$1 AND l.authored_id='phases'`, courseID).Scan(&firstID); err != nil {
		t.Fatal(err)
	}
	quoteBody := map[string]any{"action": "lesson_content", "narration_characters": 100, "course_id": courseID}
	stale := call(post, "/v1/quotes", quoteBody, 200)["id"].(string)
	call(post, "/v1/quotes/"+stale+"/accept", struct{}{}, 200)
	call(http.MethodPut, "/v1/courses/"+courseID+"/lesson-length", map[string]string{"lesson_length": "long"}, 200)
	long := call(http.MethodGet, estimatePath, nil, 200)
	if long["lesson_length"] != "long" || long["content_credits"] != float64(cfg.LessonContentCredits("long")) {
		t.Fatalf("long estimate: %v", long)
	}
	call(post, "/v1/lessons/"+firstID+"/prepare", map[string]string{"quote_id": stale}, 409)
	var reserved int
	if err := db.Pool.QueryRow(ctx, `SELECT count(*) FROM credit_jobs`).Scan(&reserved); err != nil || reserved != jobsBefore {
		t.Fatalf("estimate or stale prepare reserved Credits: %d (%v)", reserved, err)
	}

	// The next Lesson is generated with 8 Slides.
	fresh := call(post, "/v1/quotes", quoteBody, 200)["id"].(string)
	call(post, "/v1/quotes/"+fresh+"/accept", struct{}{}, 200)
	generation := call(post, "/v1/lessons/"+firstID+"/prepare", map[string]string{"quote_id": fresh}, 202)["id"].(string)
	if err := lessons.RunLessonGeneration(ctx, generation); err != nil {
		t.Fatal(err)
	}
	select {
	case req := <-mock.requests:
		if req.GetLessonLength() != "long" {
			t.Fatalf("engine request length %q", req.GetLessonLength())
		}
	default:
		t.Fatal("lesson generation did not reach the engine")
	}
	var slides int
	if err := db.Pool.QueryRow(ctx, `SELECT count(*) FROM lesson_slides WHERE lesson_stub_id=$1`, firstID).Scan(&slides); err != nil || slides != 8 {
		t.Fatalf("generated slides: %d (%v)", slides, err)
	}
	// Changing the length again leaves the generated Lesson as it is.
	call(http.MethodPut, "/v1/courses/"+courseID+"/lesson-length", map[string]string{"lesson_length": "short"}, 200)
	if err := db.Pool.QueryRow(ctx, `SELECT count(*) FROM lesson_slides WHERE lesson_stub_id=$1`, firstID).Scan(&slides); err != nil || slides != 8 {
		t.Fatalf("generated Lesson changed with the length: %d (%v)", slides, err)
	}
}
