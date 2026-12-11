package interactions

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"unicode/utf8"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

type fakeGrader struct {
	res *enginev1.GradeFreeTextResponse
	err error
	req *enginev1.GradeFreeTextRequest
}

func (f *fakeGrader) GradeFreeText(_ context.Context, r *enginev1.GradeFreeTextRequest) (*enginev1.GradeFreeTextResponse, error) {
	f.req = r
	return f.res, f.err
}

var card = player.Interaction{Kind: player.InteractionExplainWhy, Prompt: "Why?", ModelAnswer: "Because.",
	KeyIdeas: []player.KeyIdea{{ID: "k1", Text: "first"}, {ID: "k2", Text: "second"}}}

func grades(statuses ...enginev1.IdeaStatus) *enginev1.GradeFreeTextResponse {
	res := &enginev1.GradeFreeTextResponse{}
	for i, s := range statuses {
		res.Ideas = append(res.Ideas, &enginev1.IdeaGrade{Id: card.KeyIdeas[i].ID, Status: s})
	}
	return res
}

func TestGradeMapsStatusesAndCoverageAndSendsStoredRubric(t *testing.T) {
	g := &fakeGrader{res: grades(enginev1.IdeaStatus_IDEA_STATUS_PRESENT, enginev1.IdeaStatus_IDEA_STATUS_PARTIAL)}
	s := New(Options{Grader: g})
	got := s.grade(t.Context(), card, player.InteractionExplainWhy, "my answer")
	if got.SelfCheck || len(got.Ideas) != 2 || got.Ideas[0].Status != "present" || got.Ideas[1].Status != "partial" || got.Coverage == nil || *got.Coverage != 0.75 {
		t.Fatalf("unexpected grade %+v", got)
	}
	if g.req.GetPrompt() != "Why?" || len(g.req.GetKeyIdeas()) != 2 || g.req.GetAnswer() != "my answer" || g.req.GetLimits() == nil ||
		g.req.GetKind() != enginev1.InteractionKind_INTERACTION_KIND_EXPLAIN_WHY {
		t.Fatalf("unexpected engine request %+v", g.req)
	}
}

func TestGradeFailsOpenToSelfCheck(t *testing.T) {
	for name, g := range map[string]*fakeGrader{
		"engine error":  {err: errors.New("unavailable")},
		"missing idea":  {res: grades(enginev1.IdeaStatus_IDEA_STATUS_PRESENT)},
		"unknown state": {res: grades(enginev1.IdeaStatus_IDEA_STATUS_PRESENT, enginev1.IdeaStatus_IDEA_STATUS_UNSPECIFIED)},
		"wrong id": {res: &enginev1.GradeFreeTextResponse{Ideas: []*enginev1.IdeaGrade{
			{Id: "k2", Status: enginev1.IdeaStatus_IDEA_STATUS_PRESENT}, {Id: "k1", Status: enginev1.IdeaStatus_IDEA_STATUS_PRESENT}}}},
	} {
		got := New(Options{Grader: g}).grade(t.Context(), card, player.InteractionExplainWhy, "x")
		if !got.SelfCheck || got.Reason != "unavailable" || got.Ideas != nil {
			t.Fatalf("%s: want self-check, got %+v", name, got)
		}
	}
	if got := New(Options{}).grade(t.Context(), card, player.InteractionFreeRecall, "x"); !got.SelfCheck {
		t.Fatalf("no grader: want self-check, got %+v", got)
	}
}

func TestCoverageRoundsToTwoDecimals(t *testing.T) {
	if c := Coverage([]IdeaGrade{{Status: "present"}, {Status: "absent"}, {Status: "partial"}}); c != 0.5 {
		t.Fatalf("coverage %v", c)
	}
	if c := Coverage([]IdeaGrade{{Status: "present"}, {Status: "absent"}, {Status: "absent"}}); c != 0.33 {
		t.Fatalf("coverage %v", c)
	}
}

func serve(s *Service, owner, path, body string) *httptest.ResponseRecorder {
	r := httptest.NewRequestWithContext(context.Background(), http.MethodPost, path, strings.NewReader(body))
	if owner != "" {
		r = r.WithContext(accounts.WithLearnerID(r.Context(), owner))
	}
	mux := http.NewServeMux()
	mux.Handle("POST /v1/courses/{id}/lessons/{lessonId}/interactions/{kind}/grade", s)
	w := httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	return w
}

func TestRequestValidationHappensBeforeAnyLookupOrCall(t *testing.T) {
	const (
		owner  = "a1111111-1111-4111-8111-111111111111"
		course = "c1111111-1111-4111-8111-111111111111"
		lesson = "d1111111-1111-4111-8111-111111111111"
	)
	base := "/v1/courses/" + course + "/lessons/" + lesson + "/interactions/"
	disabled := New(Options{})
	if w := serve(disabled, owner, base+"explain_why/grade", `{"answer":"x","input":"text"}`); w.Code != http.StatusNotFound {
		t.Fatalf("disabled: %d", w.Code)
	}
	if w := serve(disabled, "", base+"explain_why/grade", `{}`); w.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous: %d", w.Code)
	}
	// Enabled without a pool still validates the request shape first; a Pool is only needed after.
	s := &Service{opts: Options{Enabled: true, Pool: nil}}
	if w := serve(s, owner, base+"explain_why/grade", `{"answer":"x","input":"text"}`); w.Code != http.StatusNotFound {
		t.Fatalf("no pool: %d", w.Code)
	}
}

func TestGradeEnvelopeFitsMaximumMultibyteAnswersAndTheRepairTurn(t *testing.T) {
	for _, answer := range []string{strings.Repeat("字", 1500), strings.Repeat("\U00020000", MaxAnswerRunes)} {
		l := gradeLimits(card, answer)
		// Engine prompt = policy and delimiters (< promptAllowance, repair turn included) + data.
		if need := int64(promptAllowance + len(answer)); int64(l.GetInputTokens()) < need || l.GetInputTokens() <= 4096 && utf8.RuneCountInString(answer) > 1000 {
			t.Fatalf("%d runes: envelope %d, need at least %d", utf8.RuneCountInString(answer), l.GetInputTokens(), need)
		}
		if worst := uint64(l.GetInputTokens())*l.GetInputNanos() + uint64(l.GetOutputTokens())*l.GetOutputNanos(); l.GetMaxCostNanos() < 2*worst {
			t.Fatalf("cost cap %d below two attempts of %d", l.GetMaxCostNanos(), worst)
		}
	}
}

func TestEngineSizeRefusalIsMarkedForQuotaRelease(t *testing.T) {
	g := &fakeGrader{err: status.Error(codes.InvalidArgument, "input_exceeds_envelope")}
	got := New(Options{Grader: g}).grade(t.Context(), card, player.InteractionExplainWhy, "x")
	if !got.SelfCheck || !got.refund {
		t.Fatalf("want self-check with refund, got %+v", got)
	}
	g.err = errors.New("unavailable")
	if got = New(Options{Grader: g}).grade(t.Context(), card, player.InteractionExplainWhy, "x"); got.refund {
		t.Fatalf("other failures keep the slot: %+v", got)
	}
}

type events struct{ got []map[string]any }

func (e *events) Capture(_, event string, p map[string]any) error {
	e.got = append(e.got, map[string]any{"event": event, "props": p})
	return nil
}
func (e *events) Close() error { return nil }

func TestGradedAnswerEmitsTheTextFreeServerEvent(t *testing.T) {
	ev := &events{}
	s := New(Options{Events: ev})
	cov := 0.5
	s.emitGraded(t.Context(), "a1111111-1111-4111-8111-111111111111", "d1111111-1111-4111-8111-111111111111", player.InteractionExplainWhy, "voice", Result{Coverage: &cov})
	s.emitGraded(t.Context(), "a1111111-1111-4111-8111-111111111111", "d1111111-1111-4111-8111-111111111111", player.InteractionFreeRecall, "text", Result{SelfCheck: true})
	if len(ev.got) != 1 || ev.got[0]["event"] != "explain_why_submitted" {
		t.Fatalf("events %v", ev.got)
	}
	p := ev.got[0]["props"].(map[string]any)
	if p["coverage"] != 0.5 || p["skipped"] != false || p["input"] != "voice" || p["source"] != "api" {
		t.Fatalf("props %v", p)
	}
	for k := range p {
		if k == "answer" || k == "text" || k == "prompt" {
			t.Fatalf("learner text leaked in %q", k)
		}
	}
}
