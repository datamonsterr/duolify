// Package interactions grades KR-2 Explain why and Free recall answers (design D2, D3).
//
// Grading is platform-paid and capped. Cards never gate the Lesson test or completion, so every
// failure is answered with a self-check response the client shows as a checklist.
package interactions

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
)

const (
	// MaxAnswerRunes bounds one Learner answer (the Engine enforces the same bound).
	MaxAnswerRunes = 2000
	// PerLesson caps platform-paid grades per Learner and Lesson (counted on Engine calls).
	PerLesson = 3
	// PerDay caps platform-paid grades per Learner and UTC day (counted on Engine calls).
	PerDay       = 30
	gradeTimeout = 16 * time.Second
)

// Grader is the Engine boundary.
type Grader interface {
	GradeFreeText(context.Context, *enginev1.GradeFreeTextRequest) (*enginev1.GradeFreeTextResponse, error)
}

// Options configures the grade endpoint.
type Options struct {
	Pool    *pgxpool.Pool
	Grader  Grader
	Enabled bool
	Logger  *slog.Logger
	// Events receives the text-free grade event; nil disables it.
	Events analytics.Events
}

// Service serves POST /v1/courses/{id}/lessons/{lessonId}/interactions/{kind}/grade.
type Service struct{ opts Options }

// New builds the service.
func New(o Options) *Service {
	if o.Logger == nil {
		o.Logger = slog.New(slog.NewTextHandler(io.Discard, nil))
	}
	return &Service{opts: o}
}

// IdeaGrade is one key idea's status.
type IdeaGrade struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

// Result is the grade response. SelfCheck means the client shows the model answer checklist.
type Result struct {
	SelfCheck     bool        `json:"self_check"`
	Reason        string      `json:"reason,omitempty"`
	Ideas         []IdeaGrade `json:"ideas,omitempty"`
	Misconception bool        `json:"misconception"`
	Coverage      *float64    `json:"coverage,omitempty"`
	// refund marks a request the Engine refused for size before any model call: its quota slot is
	// released. Never serialised.
	refund bool
}

var (
	errNotFound = errors.New("interaction not found")
	errLimit    = errors.New("grade limit")
)

// Coverage counts present as 1 and partial as 0.5, rounded to 2 decimals.
func Coverage(ideas []IdeaGrade) float64 {
	if len(ideas) == 0 {
		return 0
	}
	points := 0.0
	for _, g := range ideas {
		switch g.Status {
		case "present":
			points++
		case "partial":
			points += 0.5
		}
	}
	return math.Round(points/float64(len(ideas))*100) / 100
}

func respond(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

func fail(w http.ResponseWriter, status int, code string) {
	respond(w, status, map[string]string{"error": code})
}

func validUUID(s string) bool { _, err := uuid.Parse(s); return err == nil }

// ServeHTTP expects the caller to wrap it in authentication.
func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		fail(w, http.StatusUnauthorized, "unauthorized")
		return
	}
	course, lesson, kind := r.PathValue("id"), r.PathValue("lessonId"), r.PathValue("kind")
	if !s.opts.Enabled || s.opts.Pool == nil || !validUUID(course) || !validUUID(lesson) {
		fail(w, http.StatusNotFound, "not_found")
		return
	}
	if kind != player.InteractionExplainWhy && kind != player.InteractionFreeRecall {
		fail(w, http.StatusBadRequest, "invalid_request")
		return
	}
	var body struct {
		Answer string `json:"answer"`
		Input  string `json:"input"`
	}
	d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
	d.DisallowUnknownFields()
	if d.Decode(&body) != nil {
		fail(w, http.StatusBadRequest, "invalid_request")
		return
	}
	answer := strings.TrimSpace(body.Answer)
	if answer == "" || !utf8.ValidString(answer) || utf8.RuneCountInString(answer) > MaxAnswerRunes || strings.ContainsRune(answer, 0) || (body.Input != "text" && body.Input != "voice") {
		fail(w, http.StatusBadRequest, "invalid_request")
		return
	}
	ctx := r.Context()
	card, err := s.interaction(ctx, owner, course, lesson, kind)
	if errors.Is(err, errNotFound) {
		fail(w, http.StatusNotFound, "not_found")
		return
	}
	if err != nil {
		respond(w, http.StatusOK, Result{SelfCheck: true, Reason: "unavailable"})
		return
	}
	id, reason, err := s.reserve(ctx, owner, lesson, kind, body.Input, answer)
	if err != nil {
		if !errors.Is(err, errLimit) {
			reason = "unavailable"
		}
		respond(w, http.StatusOK, Result{SelfCheck: true, Reason: reason})
		return
	}
	result := s.grade(ctx, card, kind, answer)
	if result.refund {
		// The Engine refused the size before any model call: nothing was spent, so no quota slot.
		if _, err = s.opts.Pool.Exec(context.WithoutCancel(ctx), `DELETE FROM lesson_interaction_answers WHERE id=$1::uuid`, id); err != nil {
			s.opts.Logger.Warn("interaction quota not released", "error", err)
		}
	}
	if !result.SelfCheck {
		grades := make(map[string]string, len(result.Ideas))
		for _, g := range result.Ideas {
			grades[g.ID] = g.Status
		}
		raw, _ := json.Marshal(grades)
		if _, err = s.opts.Pool.Exec(context.WithoutCancel(ctx), `UPDATE lesson_interaction_answers SET grades=$2,misconception=$3,coverage=$4 WHERE id=$1::uuid`, id, raw, result.Misconception, *result.Coverage); err != nil {
			s.opts.Logger.Warn("interaction grade not stored", "error", err)
		}
		s.emitGraded(ctx, owner, lesson, kind, body.Input, result)
	}
	respond(w, http.StatusOK, result)
}

// interaction reads the card from the Learner's own stored Lesson; the client never supplies it.
// It applies the playback authorization (enrollment, unlocked, not deleted, not moderation-blocked)
// before any quota or paid call.
func (s *Service) interaction(ctx context.Context, owner, course, lesson, kind string) (player.Interaction, error) {
	var raw []byte
	err := s.opts.Pool.QueryRow(ctx, `SELECT COALESCE(g.manifest->'interactions','[]'::jsonb) FROM generated_lessons g
		JOIN course_lesson_stubs l ON l.id=g.lesson_stub_id AND l.learner_id=g.learner_id
		JOIN course_units u ON u.id=l.unit_id JOIN courses c ON c.id=u.course_id
		JOIN course_enrollments e ON e.course_id=c.id AND e.learner_id=$2::uuid
		WHERE g.lesson_stub_id=$1::uuid AND g.learner_id=$2::uuid AND u.course_id=$3::uuid AND `+player.PlayableConditions, lesson, owner, course).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return player.Interaction{}, errNotFound
	}
	if err != nil {
		return player.Interaction{}, err
	}
	var cards []player.Interaction
	if err = json.Unmarshal(raw, &cards); err != nil {
		return player.Interaction{}, err
	}
	for _, card := range cards {
		if card.Kind == kind && len(card.KeyIdeas) > 0 {
			return card, nil
		}
	}
	return player.Interaction{}, errNotFound
}

// reserve records the attempt under a per-Learner lock so concurrent requests cannot pass a cap.
func (s *Service) reserve(ctx context.Context, owner, lesson, kind, input, answer string) (string, string, error) {
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return "", "", err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('lesson_interaction_answers:'||$1, 0))`, owner); err != nil {
		return "", "", err
	}
	var perLesson, perDay int
	if err = tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE lesson_stub_id=$2::uuid),
		count(*) FILTER (WHERE created_at >= date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
		FROM lesson_interaction_answers WHERE learner_id=$1::uuid`, owner, lesson).Scan(&perLesson, &perDay); err != nil {
		return "", "", err
	}
	if perLesson >= PerLesson {
		return "", "lesson_limit", errLimit
	}
	if perDay >= PerDay {
		return "", "daily_limit", errLimit
	}
	var id string
	if err = tx.QueryRow(ctx, `INSERT INTO lesson_interaction_answers(learner_id,lesson_stub_id,kind,input,answer_text)
		VALUES($1::uuid,$2::uuid,$3,$4,$5) RETURNING id::text`, owner, lesson, kind, input, answer).Scan(&id); err != nil {
		return "", "", err
	}
	return id, "", tx.Commit(ctx)
}

// promptAllowance covers the Engine's fixed grader policy, the delimiters and the repair turn.
const promptAllowance = 2048

// gradeLimits sizes the Engine input envelope (bytes) for this request: the fixed allowance plus
// the JSON-escaped rubric and answer (the Engine escapes `</` and so grows data up to 1.5x). A
// multibyte answer of the maximum length therefore fits; the cost cap covers two attempts.
func gradeLimits(card player.Interaction, answer string) *enginev1.UsageLimits {
	data, _ := json.Marshal(struct {
		Prompt, ModelAnswer, Answer string
		KeyIdeas                    []player.KeyIdea
	}{card.Prompt, card.ModelAnswer, answer, card.KeyIdeas})
	input := promptAllowance + len(data)*3/2
	const inputNanos, outputTokens, outputNanos = 40, 300, 141
	perAttempt := int64(input)*inputNanos + outputTokens*outputNanos
	return &enginev1.UsageLimits{InputTokens: uint32(input), //nolint:gosec // bounded by the 16 KiB request body
		OutputTokens: outputTokens, TimeoutMs: 12000, MaxAttempts: 2,
		MaxCostNanos: uint64(max(1500000, 2*perAttempt)), InputNanos: inputNanos, OutputNanos: outputNanos, CacheWriteNanos: 48, CacheReadNanos: 10}
}

// emitGraded sends the text-free grade event unless the Learner opted out. The client does not
// send this event for graded answers (only for skips and self-checks), so it is counted once.
func (s *Service) emitGraded(ctx context.Context, owner, lesson, kind, input string, r Result) {
	if s.opts.Events == nil || r.Coverage == nil {
		return
	}
	if s.opts.Pool != nil {
		var optOut bool
		if s.opts.Pool.QueryRow(ctx, `SELECT analytics_opt_out FROM learner_profiles WHERE learner_id=$1::uuid`, owner).Scan(&optOut) != nil || optOut {
			return
		}
	}
	event := "explain_why_submitted"
	if kind == player.InteractionFreeRecall {
		event = "free_recall_submitted"
	}
	props := map[string]any{"lesson_id": lesson, "coverage": *r.Coverage, "skipped": false, "input": input,
		"source": "api", "platform": "web", "app_version": "0.1.0"}
	if err := s.opts.Events.Capture(owner, event, props); err != nil {
		s.opts.Logger.Warn("interaction analytics capture failed", "event", event)
	}
}

var statuses = map[enginev1.IdeaStatus]string{
	enginev1.IdeaStatus_IDEA_STATUS_PRESENT: "present",
	enginev1.IdeaStatus_IDEA_STATUS_PARTIAL: "partial",
	enginev1.IdeaStatus_IDEA_STATUS_ABSENT:  "absent",
}

func (s *Service) grade(ctx context.Context, card player.Interaction, kind, answer string) Result {
	unavailable := Result{SelfCheck: true, Reason: "unavailable"}
	if s.opts.Grader == nil {
		return unavailable
	}
	engineKind := enginev1.InteractionKind_INTERACTION_KIND_EXPLAIN_WHY
	if kind == player.InteractionFreeRecall {
		engineKind = enginev1.InteractionKind_INTERACTION_KIND_FREE_RECALL
	}
	ideas := make([]*enginev1.KeyIdea, 0, len(card.KeyIdeas))
	for _, idea := range card.KeyIdeas {
		ideas = append(ideas, &enginev1.KeyIdea{Id: idea.ID, Text: idea.Text})
	}
	callCtx, cancel := context.WithTimeout(ctx, gradeTimeout)
	defer cancel()
	res, err := s.opts.Grader.GradeFreeText(callCtx, &enginev1.GradeFreeTextRequest{
		Kind: engineKind, Prompt: card.Prompt, KeyIdeas: ideas, ModelAnswer: card.ModelAnswer,
		Answer: answer, Limits: gradeLimits(card, answer),
	})
	if err != nil || len(res.GetIdeas()) != len(card.KeyIdeas) {
		if err != nil {
			s.opts.Logger.Info("interaction grade unavailable", "kind", kind, "error", err)
			if status.Code(err) == codes.InvalidArgument {
				unavailable.refund = true
			}
		}
		return unavailable
	}
	out := Result{Ideas: make([]IdeaGrade, 0, len(card.KeyIdeas)), Misconception: res.GetMisconception()}
	for i, g := range res.GetIdeas() {
		status, ok := statuses[g.GetStatus()]
		if !ok || g.GetId() != card.KeyIdeas[i].ID {
			return unavailable
		}
		out.Ideas = append(out.Ideas, IdeaGrade{ID: g.GetId(), Status: status})
	}
	coverage := Coverage(out.Ideas)
	out.Coverage = &coverage
	return out
}
