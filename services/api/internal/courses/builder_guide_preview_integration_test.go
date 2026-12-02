//go:build integration

package courses_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/httpapi"
	"github.com/datamonsterr/duolify/services/api/internal/worker"
	"google.golang.org/protobuf/proto"
)

// guideLessons is the Lesson engine of the CB12b test: it records the Cast each request carries and,
// like the real Engine, narrates through the pinned guide when one is present.
type guideLessons struct {
	mu       sync.Mutex
	personas []string
	revised  []string
}

func (e *guideLessons) ReviseLesson(_ context.Context, r *enginev1.ReviseLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	e.mu.Lock()
	e.revised = append(e.revised, r.GetCharacterPersonasJson())
	e.mu.Unlock()
	next, _ := proto.Clone(r.GetBase()).(*enginev1.Lesson)
	if next == nil || len(next.Slides) == 0 {
		return nil, nil, errors.New("base lesson missing")
	}
	next.Slides[0].Narration = "Shadows."
	next.VariantPool = []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
		{QuestionId: "v1", TopicId: "eclipse", VariantOf: "q1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
	}}}
	if raw := r.GetCharacterPersonasJson(); raw != "" {
		next.Slides[0].Segments = []*enginev1.CharacterSegment{{SpeakerKey: "guide", Text: "Brief, from the guide.", Expression: "happy", StartMs: 0, DurationMs: 3000}}
	}
	return next, []*enginev1.Usage{{Provider: "mock", Model: "mock-lesson", Attempt: 1, Delivered: true, InputTokens: 10, OutputTokens: 10}}, nil
}

func (e *guideLessons) revisions() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]string(nil), e.revised...)
}

func (e *guideLessons) GenerateLesson(_ context.Context, r *enginev1.GenerateLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	e.mu.Lock()
	e.personas = append(e.personas, r.GetCharacterPersonasJson())
	e.mu.Unlock()
	slide := &enginev1.Slide{SlideId: "s1", Html: `<div id="root"><h1>Eclipses</h1></div>`, DurationMs: 3000, Narration: "Shadows line up.", TopicIds: []string{"eclipse"}}
	if raw := r.GetCharacterPersonasJson(); raw != "" {
		var cast characters.LessonCastSnapshot
		if err := json.Unmarshal([]byte(raw), &cast); err != nil {
			return nil, nil, err
		}
		slide.Segments = []*enginev1.CharacterSegment{{SpeakerKey: "guide", Text: "Hi, " + cast.Speakers["guide"].Spec.Info.Name + " here.", Expression: "happy", StartMs: 0, DurationMs: 3000}}
	}
	return &enginev1.Lesson{
		Slides: []*enginev1.Slide{slide},
		Test:   []*enginev1.Question{{QuestionId: "q1", TopicId: "eclipse", Prompt: "What lines up?", Choices: []string{"Shadows", "Clouds"}, AnswerIndex: 0, Explanation: "Shadows line up."}},
		VariantPool: []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
			{QuestionId: "v1", TopicId: "eclipse", VariantOf: "q1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
		}}},
	}, []*enginev1.Usage{{Provider: "mock", Model: "mock-lesson", Attempt: 1, Delivered: true, InputTokens: 10, OutputTokens: 10}}, nil
}

func (e *guideLessons) last() string {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.personas) == 0 {
		return "<no call>"
	}
	return e.personas[len(e.personas)-1]
}

func (e *guideLessons) calls() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return len(e.personas)
}

func TestBuilderPreviewUsesPinnedGuide(t *testing.T) {
	pool, _ := objectPurgeDB(t)
	ctx := t.Context()
	if err := worker.Migrate(ctx, pool, slog.New(slog.NewTextHandler(io.Discard, nil))); err != nil {
		t.Fatal(err)
	}
	mail := new(accounts.MailSink)
	auth, err := accounts.New(pool, strings.Repeat("builder-pin", 4), mail)
	if err != nil {
		t.Fatal(err)
	}
	lessons := &guideLessons{}
	objects := &previewObjects{values: map[string][]byte{}}
	casts := characters.NewService(pool, nil, nil)
	service := courses.New(courses.Options{Pool: pool, Objects: objects, PlanEngine: &planEngine{}, LessonEngine: lessons, Casts: casts, AssetOrigin: "https://assets.example.test", Environment: "test"})
	server := httptest.NewServer(httpapi.New(httpapi.Dependencies{Accounts: auth, CourseBrief: service}, slog.New(slog.NewTextHandler(io.Discard, nil))))
	defer server.Close()
	call := func(method, path, token string, headers map[string]string, body any) (int, []byte) {
		t.Helper()
		raw, _ := json.Marshal(body)
		req, err := http.NewRequestWithContext(ctx, method, server.URL+path, bytes.NewReader(raw))
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Content-Type", "application/json")
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		response, err := server.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = response.Body.Close() }()
		out, _ := io.ReadAll(response.Body)
		return response.StatusCode, out
	}
	email := "pinned-guide@example.test"
	call(http.MethodPost, "/v1/auth/code", "", nil, map[string]any{"email": email, "age_confirmed": true})
	_, raw := call(http.MethodPost, "/v1/auth/verify", "", nil, map[string]any{"email": email, "age_confirmed": true, "code": mail.Code(email)})
	var login struct {
		AccessToken string `json:"access_token"`
	}
	if json.Unmarshal(raw, &login) != nil || login.AccessToken == "" {
		t.Fatal("login failed")
	}
	token := login.AccessToken

	seq := 0
	// planned drives a fresh session through details, confirm and plan with the given guide choice.
	planned := func(character any) (courses.BuilderSession, string) {
		t.Helper()
		seq++
		key := fmt.Sprintf("pin-%d", seq)
		status, raw := call(http.MethodPost, "/v1/builder-sessions", token, map[string]string{"Idempotency-Key": key}, map[string]any{})
		var session courses.BuilderSession
		if status != 201 || json.Unmarshal(raw, &session) != nil {
			t.Fatal("create session", status)
		}
		var owner string
		if err := pool.QueryRow(ctx, `SELECT learner_id::text FROM builder_sessions WHERE id=$1::uuid`, session.SessionID).Scan(&owner); err != nil {
			t.Fatal(err)
		}
		answers := map[string]any{"topic": "Astronomy", "goal": "Read the night sky", "include_topics": "Planets, Moon phases", "skip_topics": "Astrology", "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": "2w", "days_per_week": 1, "character_id": character, "lesson_styles": []string{"stories"}}
		if status, raw = call(http.MethodPut, "/v1/builder-sessions/"+session.SessionID, token, map[string]string{"Idempotency-Key": key + "-put", "If-Match": `"1"`}, map[string]any{"answers": answers}); status != 200 || json.Unmarshal(raw, &session) != nil {
			t.Fatal("answers", status, string(raw))
		}
		if status, raw = call(http.MethodPost, "/v1/builder-sessions/"+session.SessionID+"/confirm-details", token, map[string]string{"Idempotency-Key": key + "-confirm", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{}); status != 200 || json.Unmarshal(raw, &session) != nil {
			t.Fatal("confirm", status, string(raw))
		}
		if status, raw = call(http.MethodPost, "/v1/builder-sessions/"+session.SessionID+"/plan", token, map[string]string{"Idempotency-Key": key + "-plan", "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{}); status != 200 || json.Unmarshal(raw, &session) != nil || session.State != "plan_ready" {
			t.Fatal("plan", status, string(raw))
		}
		return session, owner
	}
	// created starts creation and runs the durable job to its end.
	created := func(session courses.BuilderSession) courses.BuilderSession {
		t.Helper()
		action := ""
		for _, b := range session.Turns[len(session.Turns)-1].Blocks {
			for _, a := range b.Actions {
				if a.Kind == "create_course" {
					action = a.ActionID
				}
			}
		}
		status, raw := call(http.MethodPost, "/v1/builder-sessions/"+session.SessionID+"/create", token, map[string]string{"Idempotency-Key": "create-" + session.SessionID, "If-Match": fmt.Sprintf(`"%d"`, session.Revision)}, map[string]any{"action_id": action, "plan_id": *session.PlanID, "plan_revision": session.PlanRevision})
		var started courses.BuilderSession
		if status != 200 || json.Unmarshal(raw, &started) != nil || started.JobID == nil {
			t.Fatal("create", status, string(raw))
		}
		if err := service.RunBuilderCreation(ctx, *started.JobID, true); err != nil {
			t.Fatal(err)
		}
		status, raw = call(http.MethodGet, "/v1/builder-sessions/"+session.SessionID, token, nil, nil)
		var done courses.BuilderSession
		if status != 200 || json.Unmarshal(raw, &done) != nil {
			t.Fatal("reload", status)
		}
		return done
	}
	addCharacter := func(owner, id, name string) {
		t.Helper()
		spec := characters.DefaultGuideFixture()
		spec.Info.Name = name
		raw, _ := json.Marshal(spec)
		if _, err := pool.Exec(ctx, `INSERT INTO characters(id,learner_id,current_version) VALUES($1::uuid,$2::uuid,2)`, id, owner); err != nil {
			t.Fatal(err)
		}
		if _, err := pool.Exec(ctx, `INSERT INTO character_versions(character_id,version,spec) VALUES($1::uuid,2,$2)`, id, raw); err != nil {
			t.Fatal(err)
		}
	}

	// Owned guide: its pinned version reaches the Engine as a Cast snapshot and narrates the preview.
	const nova, gone = "cb12b000-0000-4000-8000-000000000001", "cb12b000-0000-4000-8000-000000000002"
	plain, owner := planned(nil)
	addCharacter(owner, nova, "Nova")
	owned, _ := planned(nova)
	done := created(owned)
	if done.State != "preview_ready" || done.CourseID == nil || done.SelectedPreviewVersionID == nil {
		t.Fatalf("owned guide: %s %+v", done.State, done.Turns[len(done.Turns)-1])
	}
	var cast characters.LessonCastSnapshot
	if err := json.Unmarshal([]byte(lessons.last()), &cast); err != nil || len(cast.Speakers) != 1 || cast.Speakers["guide"].CharacterID != nova || cast.Speakers["guide"].CharacterVersion != 2 || cast.CastSource != "custom" {
		t.Fatalf("engine cast: %v %s", err, lessons.last())
	}
	// A later edit of the Character never changes the pinned snapshot revisions reuse.
	if _, err := pool.Exec(ctx, `UPDATE characters SET current_version=3 WHERE id=$1::uuid`, nova); err != nil {
		t.Fatal(err)
	}
	pinned, err := service.BuilderCastFor(ctx, owner, *done.CourseID)
	if err != nil || pinned == nil || pinned.Speakers["guide"].CharacterVersion != 2 {
		t.Fatalf("revision cast: %v %+v", err, pinned)
	}
	status, raw := call(http.MethodGet, "/v1/builder-sessions/"+owned.SessionID+"/previews/"+*done.SelectedPreviewVersionID, token, nil, nil)
	var preview struct {
		Slides []struct {
			Segments []characters.SlideSegment `json:"segments"`
		} `json:"slides"`
	}
	if status != 200 || json.Unmarshal(raw, &preview) != nil || len(preview.Slides) != 1 || len(preview.Slides[0].Segments) != 1 || preview.Slides[0].Segments[0].SpeakerLabel != "Nova" || preview.Slides[0].Segments[0].Text != "Hi, Nova here." {
		t.Fatalf("preview speaker: %d %s", status, raw)
	}

	// A revision narrates with the same pinned guide (version 2, not the edited current version) and
	// its preview read projects the guide's speaker.
	var revisionAction string
	for _, b := range done.Turns[len(done.Turns)-1].Blocks {
		for _, a := range b.Actions {
			if a.Kind == "request_revision" {
				revisionAction = a.ActionID
			}
		}
	}
	status, raw = call(http.MethodPost, "/v1/builder-sessions/"+owned.SessionID+"/revisions", token, map[string]string{"Idempotency-Key": "revise-pinned", "If-Match": fmt.Sprintf(`"%d"`, done.Revision)}, map[string]any{"action_id": revisionAction, "base_version_id": *done.SelectedPreviewVersionID, "feedback": map[string]any{"chips": []string{"short"}}})
	var revising courses.BuilderSession
	if status != 200 || json.Unmarshal(raw, &revising) != nil || revising.JobID == nil {
		t.Fatal("revise", status, string(raw))
	}
	if err = service.RunBuilderRevision(ctx, *revising.JobID, true); err != nil {
		t.Fatal(err)
	}
	var revisedCast characters.LessonCastSnapshot
	sent := lessons.revisions()
	if len(sent) != 1 || json.Unmarshal([]byte(sent[0]), &revisedCast) != nil || revisedCast.Speakers["guide"].CharacterID != nova || revisedCast.Speakers["guide"].CharacterVersion != 2 {
		t.Fatalf("revision cast: %q", sent)
	}
	var v2 string
	if err = pool.QueryRow(ctx, `SELECT id::text FROM builder_preview_versions WHERE session_id=$1::uuid AND version_number=2`, owned.SessionID).Scan(&v2); err != nil {
		t.Fatal("no v2", err)
	}
	status, raw = call(http.MethodGet, "/v1/builder-sessions/"+owned.SessionID+"/previews/"+v2, token, nil, nil)
	if status != 200 || json.Unmarshal(raw, &preview) != nil || len(preview.Slides) != 1 || len(preview.Slides[0].Segments) != 1 || preview.Slides[0].Segments[0].SpeakerLabel != "Nova" {
		t.Fatalf("revised preview speaker: %d %s", status, raw)
	}

	// Explicit none is plain narration: no Cast reaches the Engine (the default Cast never applies),
	// nothing is pinned, and the preview carries no speaker.
	callsBefore := lessons.calls()
	plainDone := created(plain)
	if plainDone.State != "preview_ready" || lessons.calls() != callsBefore+1 || lessons.last() != "" {
		t.Fatalf("plain narration: %s calls=%d cast=%q", plainDone.State, lessons.calls(), lessons.last())
	}
	if none, err := service.BuilderCastFor(ctx, owner, *plainDone.CourseID); err != nil || none != nil {
		t.Fatalf("plain pinned a cast: %v %+v", err, none)
	}
	status, raw = call(http.MethodGet, "/v1/builder-sessions/"+plain.SessionID+"/previews/"+*plainDone.SelectedPreviewVersionID, token, nil, nil)
	if status != 200 || strings.Contains(string(raw), "segments") {
		t.Fatalf("plain preview: %d %s", status, raw)
	}

	// A guide deleted between confirm and create is a status.error with retry or change details;
	// no provider call, reservation or credit entry is made.
	addCharacter(owner, gone, "Ghost")
	doomed, _ := planned(gone)
	if _, err := pool.Exec(ctx, `UPDATE characters SET deleted_at=now() WHERE id=$1::uuid`, gone); err != nil {
		t.Fatal(err)
	}
	callsBefore = lessons.calls()
	failed := created(doomed)
	last := failed.Turns[len(failed.Turns)-1].Blocks[0]
	kinds := []string{}
	for _, a := range last.Actions {
		kinds = append(kinds, a.Kind)
	}
	if last.Type != "status.error" || last.Payload["reason_code"] != "conflict" || strings.Join(kinds, ",") != "retry_job,change_details" {
		t.Fatalf("deleted guide: %+v", last)
	}
	var reservations, entries int
	if err := pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM builder_limit_reservations WHERE session_id=$1::uuid AND kind='preview'), (SELECT count(*) FROM credit_entries WHERE learner_id=$2::uuid)`, doomed.SessionID, owner).Scan(&reservations, &entries); err != nil {
		t.Fatal(err)
	}
	if lessons.calls() != callsBefore || reservations != 0 || entries != 0 {
		t.Fatalf("deleted guide cost something: calls=%d reservations=%d entries=%d", lessons.calls()-callsBefore, reservations, entries)
	}
}
