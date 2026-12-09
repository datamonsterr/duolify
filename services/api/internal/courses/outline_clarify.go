package courses

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/jackc/pgx/v5"
)

// Outline clarifying questions (LQ-4). The preview asks 0 to 3 questions; each answer is stored on
// the outline draft, so it shares the draft's retention (the brief's 30-day expiry), erasure
// cascade and export, and goes to the Course planner as untrusted data. No model-generated question
// id, question, or answer is ever sent to analytics.
const (
	MaxClarifyingQuestions = 3
	MaxClarifyOptions      = 4
	MaxClarifyText         = 300
	MaxClarifyOption       = 120
	MaxClarifyAnswer       = 300
)

var clarifyVersion = regexp.MustCompile(`^[A-Za-z0-9_.+-]{1,100}$`)
var clarifyID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)

// Clarification is one stored answer. The question text is kept with it because the questions
// themselves are not stored: they exist only in the preview that asked them.
type Clarification struct {
	QuestionID string `json:"question_id"`
	Question   string `json:"question"`
	Answer     string `json:"answer"`
}

type clarificationQuestion struct {
	QuestionID string `json:"question_id"`
	Question   string `json:"question"`
}

func currentClarificationQuestions(questions []clarificationQuestion) (map[string]string, bool) {
	if len(questions) > MaxClarifyingQuestions {
		return nil, false
	}
	current := make(map[string]string, len(questions))
	for _, question := range questions {
		if !clarifyID.MatchString(question.QuestionID) || !clarifyText(question.Question, MaxClarifyText) || current[question.QuestionID] != "" {
			return nil, false
		}
		current[question.QuestionID] = strings.TrimSpace(question.Question)
	}
	return current, true
}

type clarifyInput struct {
	QuestionIDs []string `json:"question_ids"`
	QuestionID  string   `json:"question_id"`
	Question    string   `json:"question"`
	Answer      string   `json:"answer"`
	Skipped     bool     `json:"skipped"`
}

func (in clarifyInput) validQuestionSet() bool {
	if len(in.QuestionIDs) == 0 || len(in.QuestionIDs) > MaxClarifyingQuestions {
		return false
	}
	seen := make(map[string]bool, len(in.QuestionIDs))
	for _, id := range in.QuestionIDs {
		if !clarifyID.MatchString(id) || seen[id] {
			return false
		}
		seen[id] = true
	}
	return seen[in.QuestionID]
}

// validClarifyingQuestions reports whether the preview's questions meet the contract.
func validClarifyingQuestions(questions []*enginev1.ClarifyingQuestion) bool {
	if len(questions) > MaxClarifyingQuestions {
		return false
	}
	seen := map[string]bool{}
	for _, q := range questions {
		id := strings.TrimSpace(q.GetQuestionId())
		if !clarifyID.MatchString(q.GetQuestionId()) || seen[id] || !clarifyText(q.GetText(), MaxClarifyText) || len(q.GetOptions()) < 2 || len(q.GetOptions()) > MaxClarifyOptions {
			return false
		}
		seen[id] = true
		for _, option := range q.GetOptions() {
			if !clarifyText(option, MaxClarifyOption) {
				return false
			}
		}
	}
	return true
}

// DropInvalidClarifyingQuestions clears the preview's questions when any breaks the contract.
// They are an optional extra, so they never make a paid preview invalid.
func DropInvalidClarifyingQuestions(r *enginev1.PreviewCourseResponse) {
	if r != nil && !validClarifyingQuestions(r.ClarifyingQuestions) {
		r.ClarifyingQuestions = nil
	}
}

// FilterClarifying applies the OUTLINE_CLARIFY_ENABLED kill switch and the contract to a preview.
func (s *Service) FilterClarifying(r *enginev1.PreviewCourseResponse) {
	if s.opts.OutlineClarifyDisabled && r != nil {
		r.ClarifyingQuestions = nil
	}
	DropInvalidClarifyingQuestions(r)
}

func clarifyText(v string, limit int) bool {
	return utf8.ValidString(v) && strings.TrimSpace(v) != "" && !strings.ContainsRune(v, 0) && utf8.RuneCountInString(v) <= limit
}

func (in clarifyInput) validate() bool {
	if !clarifyID.MatchString(in.QuestionID) {
		return false
	}
	if in.Skipped {
		return in.Question == "" && in.Answer == ""
	}
	return clarifyText(in.Question, MaxClarifyText) && clarifyText(in.Answer, MaxClarifyAnswer)
}

func clarificationsProto(stored []Clarification) []*enginev1.Clarification {
	out := make([]*enginev1.Clarification, 0, len(stored))
	for _, c := range stored {
		out = append(out, &enginev1.Clarification{QuestionId: c.QuestionID, Question: c.Question, Answer: c.Answer})
	}
	return out
}

// answerClarification stores or replaces one answer on the draft without touching its outline,
// revision or confirmation; a skip stores nothing. Clarifying questions are never required.
func (s *Service) answerClarification(w http.ResponseWriter, r *http.Request, owner, id string) {
	if s.opts.OutlineClarifyDisabled {
		outlineError(w, 404)
		return
	}
	var in clarifyInput
	if !decodeOutline(w, r, &in) || !in.validate() || !in.validQuestionSet() {
		outlineError(w, 400)
		return
	}
	if !s.limit(r.Context(), "outline-write:"+owner, 120, time.Hour) {
		outlineError(w, 429)
		return
	}
	ctx := r.Context()
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		outlineError(w, 503)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var raw []byte
	var confirmed, hasCreation bool
	err = tx.QueryRow(ctx, `SELECT d.clarifications,d.confirmed IS NOT NULL,EXISTS(SELECT 1 FROM course_creations c WHERE c.draft_id=d.id) FROM outline_drafts d JOIN course_brief_revisions b ON b.id=d.brief_revision WHERE d.id=$1::uuid AND d.learner_id=$2::uuid AND b.expires_at>now() FOR UPDATE OF d`, id, owner).Scan(&raw, &confirmed, &hasCreation)
	if errors.Is(err, pgx.ErrNoRows) {
		outlineError(w, 404)
		return
	}
	if confirmed || hasCreation {
		outlineConflict(w, "outline_confirmed")
		return
	}
	var stored []Clarification
	if err != nil || json.Unmarshal(raw, &stored) != nil {
		outlineError(w, 503)
		return
	}
	if len(in.QuestionIDs) > 0 {
		allowed := make(map[string]bool, len(in.QuestionIDs))
		for _, questionID := range in.QuestionIDs {
			allowed[questionID] = true
		}
		current := stored[:0]
		for _, answer := range stored {
			if allowed[answer.QuestionID] {
				current = append(current, answer)
			}
		}
		stored = current
	}
	shown := !in.Skipped && len(stored) == 0
	if !in.Skipped {
		next := Clarification{QuestionID: in.QuestionID, Question: strings.TrimSpace(in.Question), Answer: strings.TrimSpace(in.Answer)}
		replaced := false
		for i := range stored {
			if stored[i].QuestionID == next.QuestionID {
				stored[i], replaced = next, true
			}
		}
		if !replaced {
			if len(stored) >= MaxClarifyingQuestions {
				outlineError(w, 400)
				return
			}
			stored = append(stored, next)
		}
	}
	raw, _ = json.Marshal(stored)
	if len(raw) > pricing.MaxOutlineClarificationJSONBytes {
		outlineError(w, 400)
		return
	}
	if _, err = tx.Exec(ctx, `UPDATE outline_drafts SET clarifications=$3,updated_at=now() WHERE id=$1::uuid AND learner_id=$2::uuid`, id, owner, raw); err != nil {
		outlineError(w, 503)
		return
	}
	d, err := readOutline(ctx, tx, owner, id)
	if err != nil || tx.Commit(ctx) != nil {
		outlineError(w, 503)
		return
	}
	s.clarifyEvent(ctx, r, owner, "outline_clarify_answered", map[string]any{"skipped": in.Skipped})
	if shown {
		count := len(in.QuestionIDs)
		if count < 1 {
			count = 1
		}
		s.clarifyEvent(ctx, r, owner, "outline_clarify_shown", map[string]any{"question_count": count})
	}
	respond(w, 200, d)
}

func (s *Service) clarifyEvent(ctx context.Context, r *http.Request, owner, event string, props map[string]any) {
	if s.opts.Pool == nil || s.opts.Events == nil {
		return
	}
	var optedOut bool
	if s.opts.Pool.QueryRow(ctx, "SELECT analytics_opt_out FROM learner_profiles WHERE learner_id=$1::uuid", owner).Scan(&optedOut) != nil || optedOut {
		return
	}
	platform := r.Header.Get("X-Platform")
	switch platform {
	case "web", "desktop", "ios", "android":
	default:
		platform = "web"
	}
	version := r.Header.Get("X-App-Version")
	if !clarifyVersion.MatchString(version) {
		version = "0.1.0"
	}
	props["source"], props["platform"], props["app_version"] = "api", platform, version
	_ = s.opts.Events.Capture(owner, event, props)
}
