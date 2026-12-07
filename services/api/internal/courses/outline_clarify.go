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
	"github.com/jackc/pgx/v5"
)

// Outline clarifying questions (LQ-4). The preview asks 0 to 3 questions; each answer is stored on
// the outline draft, so it shares the draft's retention (the brief's 30-day expiry), erasure
// cascade and export, and goes to the Course planner as untrusted data. No question or answer text
// is ever sent to analytics.
const (
	MaxClarifyingQuestions = 3
	MaxClarifyOptions      = 4
	MaxClarifyText         = 300
	MaxClarifyOption       = 120
	MaxClarifyAnswer       = 300
)

var clarifyID = regexp.MustCompile(`^[A-Za-z0-9_-]{1,40}$`)

// Clarification is one stored answer. The question text is kept with it because the questions
// themselves are not stored: they exist only in the preview that asked them.
type Clarification struct {
	QuestionID string `json:"question_id"`
	Question   string `json:"question"`
	Answer     string `json:"answer"`
}

type clarifyInput struct {
	QuestionID string `json:"question_id"`
	Question   string `json:"question"`
	Answer     string `json:"answer"`
	Skipped    bool   `json:"skipped"`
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
	var in clarifyInput
	if !decodeOutline(w, r, &in) || !in.validate() {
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
	err = tx.QueryRow(ctx, `SELECT d.clarifications FROM outline_drafts d JOIN course_brief_revisions b ON b.id=d.brief_revision WHERE d.id=$1::uuid AND d.learner_id=$2::uuid AND b.expires_at>now() FOR UPDATE OF d`, id, owner).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		outlineError(w, 404)
		return
	}
	var stored []Clarification
	if err != nil || json.Unmarshal(raw, &stored) != nil {
		outlineError(w, 503)
		return
	}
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
		raw, _ = json.Marshal(stored)
		if _, err = tx.Exec(ctx, `UPDATE outline_drafts SET clarifications=$3,updated_at=now() WHERE id=$1::uuid AND learner_id=$2::uuid`, id, owner, raw); err != nil {
			outlineError(w, 503)
			return
		}
	}
	d, err := readOutline(ctx, tx, owner, id)
	if err != nil || tx.Commit(ctx) != nil {
		outlineError(w, 503)
		return
	}
	s.clarifyEvent(ctx, owner, "outline_clarify_answered", map[string]any{"question_id": in.QuestionID, "skipped": in.Skipped})
	respond(w, 200, d)
}

// ClarifyShown records that a preview asked `count` questions (ids and counts only).
func (s *Service) ClarifyShown(ctx context.Context, owner string, count int) {
	if count > 0 {
		s.clarifyEvent(ctx, owner, "outline_clarify_shown", map[string]any{"question_count": count})
	}
}

func (s *Service) clarifyEvent(ctx context.Context, owner, event string, props map[string]any) {
	if s.opts.Pool == nil || s.opts.Events == nil {
		return
	}
	var optedOut bool
	if s.opts.Pool.QueryRow(ctx, "SELECT analytics_opt_out FROM learner_profiles WHERE learner_id=$1::uuid", owner).Scan(&optedOut) != nil || optedOut {
		return
	}
	props["source"], props["platform"], props["app_version"] = "api", "web", "0.1.0"
	_ = s.opts.Events.Capture(owner, event, props)
}
