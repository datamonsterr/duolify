package courses

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/jackc/pgx/v5"
)

// EstimatePolicyVersion identifies the schedule estimate policy shared with the Engine and the
// client: max(6, round(weeks * days_per_week * 0.9)) with positive halves rounded up, where
// weeks are 2w=2, 1m=4, 3m=12 and ongoing=8 (an initial horizon, never an unbounded course).
// testdata/schedule_estimate.json is the table all three implementations are tested against.
const EstimatePolicyVersion = 1

const (
	minPlanLessons = 6
	maxPlanLessons = 76
	maxPlanUnits   = 10
	maxPlanFocus   = 8
	maxPlanTopic   = 80
	maxPlanSkip    = 20
	maxPlanTitle   = 120
	maxPlanGoal    = 400
	maxPlanBullet  = 240
)

// PlanningWeeks returns the planning horizon of a duration.
func PlanningWeeks(duration string) (int, bool) {
	weeks, ok := map[string]int{"2w": 2, "1m": 4, "3m": 12, "ongoing": 8}[duration]
	return weeks, ok
}

// EstimateLessons is the displayed and generated Lesson count for a schedule.
func EstimateLessons(duration string, daysPerWeek int) (int, bool) {
	weeks, ok := PlanningWeeks(duration)
	if !ok || daysPerWeek < 1 || daysPerWeek > 7 {
		return 0, false
	}
	return max(minPlanLessons, (weeks*daysPerWeek*9+5)/10), true
}

// PlanUnit is a stored outline unit.
type PlanUnit struct {
	ID      string       `json:"id"`
	Title   string       `json:"title"`
	Lessons []PlanLesson `json:"lessons"`
}

// PlanLesson is a stored outline Lesson.
type PlanLesson struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Goal  string `json:"goal"`
}

// BuilderPlan is one immutable plan revision of a session.
type BuilderPlan struct {
	PlanID                string     `json:"plan_id"`
	SessionID             string     `json:"session_id"`
	PlanRevision          int32      `json:"plan_revision"`
	BriefRevision         int32      `json:"brief_revision"`
	EstimatePolicyVersion int32      `json:"estimate_policy_version"`
	UnitCount             int32      `json:"unit_count"`
	LessonCount           int32      `json:"lesson_count"`
	Units                 []PlanUnit `json:"units"`
	Rationale             []string   `json:"rationale"`
	Brief                 Brief      `json:"brief"`
}

func answerText(raw json.RawMessage) string {
	var one string
	if json.Unmarshal(raw, &one) == nil {
		return one
	}
	var many []string
	if json.Unmarshal(raw, &many) == nil {
		return strings.Join(many, ", ")
	}
	return ""
}

func answerInt(raw json.RawMessage) (int, bool) {
	var number float64
	if json.Unmarshal(raw, &number) == nil && number == float64(int(number)) {
		return int(number), true
	}
	var text string
	if json.Unmarshal(raw, &text) == nil {
		n, err := strconv.Atoi(text)
		return n, err == nil
	}
	return 0, false
}

// briefFromAnswers reads the confirmed v2 brief from the session's checkpoint answers. Answer keys
// are the brief field names; `brief_confirmed` must be true, and `character_id` must be present
// (null is explicit plain narration). Nothing is defaulted: an unconfirmed or partial brief plans
// nothing. The returned revision is the confirmation's checkpoint revision.
func briefFromAnswers(answers map[string]json.RawMessage, revisions map[string]int32) (Brief, int32, error) {
	var confirmed bool
	if json.Unmarshal(answers["brief_confirmed"], &confirmed) != nil || !confirmed || revisions["brief_confirmed"] < 1 {
		return Brief{}, 0, errors.New("brief is not confirmed")
	}
	b, err := briefFromDraftAnswers(answers)
	return b, revisions["brief_confirmed"], err
}

// briefFromDraftAnswers validates the v2 brief the answers describe, confirmed or not. It is the
// one place answer keys (the Brief field names) are read, shared by confirm-details and planning.
func briefFromDraftAnswers(answers map[string]json.RawMessage) (Brief, error) {
	b := Brief{BriefSchemaVersion: 2, Topic: answerText(answers["topic"]), Goal: answerText(answers["goal"]), IncludeTopics: answerText(answers["include_topics"]), SkipTopics: answerText(answers["skip_topics"]), Level: answerText(answers["level"]), Maths: answerText(answers["maths"]), ViewingConditions: answerText(answers["viewing_conditions"]), Language: answerText(answers["language"]), Duration: answerText(answers["duration"]), LessonStyles: []string{}}
	if n, ok := answerInt(answers["lesson_length"]); ok {
		b.LessonLength = strconv.Itoa(n)
	}
	days, ok := answerInt(answers["days_per_week"])
	if !ok || days < 1 || days > 7 {
		return Brief{}, errors.New("invalid days per week")
	}
	b.DaysPerWeek = uint32(days) //nolint:gosec // bounded 1-7 above
	if raw, present := answers["character_id"]; !present {
		b.characterIDMissing = true
	} else if id := answerText(raw); id != "" {
		b.CharacterID = &id
	}
	if raw, present := answers["lesson_styles"]; present && json.Unmarshal(raw, &b.LessonStyles) != nil {
		return Brief{}, errors.New("invalid lesson styles")
	}
	if err := b.Validate(true); err != nil {
		return Brief{}, err
	}
	if _, ok := EstimateLessons(b.Duration, int(b.DaysPerWeek)); !ok {
		return Brief{}, errors.New("invalid schedule")
	}
	return b, nil
}

// planTopics splits a free-text topic list as the Engine does.
func planTopics(text string) []string {
	var out []string
	for _, part := range strings.FieldsFunc(text, func(r rune) bool { return r == ',' || r == ';' || r == '\n' }) {
		topic := strings.Join(strings.Fields(part), " ")
		if runes := []rune(topic); len(runes) > maxPlanTopic {
			topic = string(runes[:maxPlanTopic])
		}
		if topic != "" && !slices.ContainsFunc(out, func(t string) bool { return strings.EqualFold(t, topic) }) {
			out = append(out, topic)
		}
	}
	return out
}

func planWords(text string) []string {
	return strings.FieldsFunc(strings.ToLower(text), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
}

// mentionsPhrase reports whole-word, case-insensitive containment of a phrase.
func mentionsPhrase(text, phrase string) bool {
	t, p := planWords(text), planWords(phrase)
	if len(p) == 0 {
		return false
	}
	for i := 0; i+len(p) <= len(t); i++ {
		if slices.Equal(t[i:i+len(p)], p) {
			return true
		}
	}
	return false
}

// planScope is what the confirmed brief fixes about any acceptable plan.
func planScope(b Brief) (lessons int, focus, excluded []string, err error) {
	lessons, ok := EstimateLessons(b.Duration, int(b.DaysPerWeek))
	if !ok {
		return 0, nil, nil, errors.New("invalid schedule")
	}
	excluded = planTopics(b.SkipTopics)
	excluded = excluded[:min(len(excluded), maxPlanSkip)]
	for _, topic := range planTopics(b.IncludeTopics) {
		if len(focus) < min(maxPlanFocus, lessons) && !slices.ContainsFunc(excluded, func(e string) bool { return mentionsPhrase(topic, e) || mentionsPhrase(e, topic) }) {
			focus = append(focus, topic)
		}
	}
	return lessons, focus, excluded, nil
}

func plainText(s string, limit int) bool {
	return strings.TrimSpace(s) != "" && utf8.RuneCountInString(s) <= limit && !strings.ContainsFunc(s, unicode.IsControl)
}

// validateBuilderPlan is the API's own check of Engine output: the Engine is not authoritative.
func validateBuilderPlan(b Brief, units []PlanUnit, rationale []string) error {
	lessons, focus, excluded, err := planScope(b)
	if err != nil {
		return err
	}
	if len(units) < 1 || len(units) > maxPlanUnits || len(rationale) < 1 || len(rationale) > 3 {
		return errors.New("plan shape")
	}
	seen := map[string]bool{}
	total := 0
	var texts []string
	for _, u := range units {
		if !outlineID.MatchString(u.ID) || seen[u.ID] || !plainText(u.Title, maxPlanTitle) || len(u.Lessons) < 1 || len(u.Lessons) > 20 {
			return errors.New("invalid unit")
		}
		seen[u.ID] = true
		texts = append(texts, u.Title)
		for _, l := range u.Lessons {
			if !outlineID.MatchString(l.ID) || seen[l.ID] || !plainText(l.Title, maxPlanTitle) || !plainText(l.Goal, maxPlanGoal) {
				return errors.New("invalid lesson")
			}
			seen[l.ID] = true
			texts = append(texts, l.Title, l.Goal)
		}
		total += len(u.Lessons)
	}
	if total != lessons {
		return fmt.Errorf("plan has %d lessons, schedule needs %d", total, lessons)
	}
	for _, bullet := range rationale {
		if !plainText(bullet, maxPlanBullet) {
			return errors.New("invalid rationale")
		}
		texts = append(texts, bullet)
	}
	for _, f := range focus {
		if !slices.ContainsFunc(units, func(u PlanUnit) bool { return mentionsPhrase(u.Title, f) }) {
			return errors.New("focus topic missing")
		}
	}
	for _, e := range excluded {
		if slices.ContainsFunc(texts, func(t string) bool { return mentionsPhrase(t, e) }) {
			return errors.New("excluded topic present")
		}
	}
	return nil
}

// builderPlanSteps are the design's five plan steps, in order: the draft outline is done and
// Create course is next; the lesson 1 preview, the review and the remaining build follow.
func builderPlanSteps() []any {
	steps := []any{}
	for i, id := range []string{"plan", "create", "preview", "review", "build"} {
		state := "next"
		switch i {
		case 0:
			state = "done"
		case 1:
			state = "now"
		}
		steps = append(steps, map[string]any{"id": id, "state": state})
	}
	return steps
}

func planFromProto(resp *enginev1.PlanCourseResponse) ([]PlanUnit, []string) {
	units := make([]PlanUnit, 0, len(resp.GetUnits()))
	for _, u := range resp.GetUnits() {
		unit := PlanUnit{ID: u.GetUnitId(), Title: u.GetTitle(), Lessons: make([]PlanLesson, 0, len(u.GetLessons()))}
		for _, l := range u.GetLessons() {
			unit.Lessons = append(unit.Lessons, PlanLesson{ID: l.GetLessonId(), Title: l.GetTitle(), Goal: l.GetGoal()})
		}
		units = append(units, unit)
	}
	return units, resp.GetRationale()
}

// LoadBuilderPlan reads one owned plan revision.
func (s *Service) LoadBuilderPlan(ctx context.Context, owner, sessionID, planID string) (BuilderPlan, error) {
	var p BuilderPlan
	var brief, units, rationale []byte
	err := s.opts.Pool.QueryRow(ctx, `SELECT id::text, session_id::text, plan_revision, brief_revision, estimate_policy_version, unit_count, lesson_count, brief, units, rationale
FROM builder_plans WHERE id=$1::uuid AND session_id=$2::uuid AND learner_id=$3::uuid`, planID, sessionID, owner).
		Scan(&p.PlanID, &p.SessionID, &p.PlanRevision, &p.BriefRevision, &p.EstimatePolicyVersion, &p.UnitCount, &p.LessonCount, &brief, &units, &rationale)
	if err != nil {
		return p, err
	}
	if json.Unmarshal(brief, &p.Brief) != nil || json.Unmarshal(units, &p.Units) != nil || json.Unmarshal(rationale, &p.Rationale) != nil {
		return p, errors.New("stored plan unreadable")
	}
	return p, nil
}

// ServeBuilderPlanHTTP serves POST (generate, free) and GET (the session's current plan) on
// /v1/builder-sessions/{id}/plan. The caller's identity alone selects the session.
func (s *Service) ServeBuilderPlanHTTP(w http.ResponseWriter, r *http.Request) {
	owner := accounts.LearnerID(r.Context())
	id := r.PathValue("id")
	if owner == "" {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	if !validIDs(id) {
		w.WriteHeader(http.StatusNotFound)
		return
	}
	if s.opts.Pool == nil {
		builderSessionError(w, BuilderSession{}, errors.New("unavailable"))
		return
	}
	if r.Method == http.MethodGet {
		session, err := s.LoadBuilderSession(r.Context(), owner, id)
		if err == nil && session.PlanID == nil {
			err = pgx.ErrNoRows
		}
		var plan BuilderPlan
		if err == nil {
			plan, err = s.LoadBuilderPlan(r.Context(), owner, id, *session.PlanID)
		}
		if err != nil {
			builderSessionError(w, session, err)
			return
		}
		respond(w, http.StatusOK, plan)
		return
	}
	key := r.Header.Get("Idempotency-Key")
	match := r.Header.Get("If-Match")
	expected, err := strconv.ParseInt(strings.Trim(match, `"`), 10, 32)
	var input struct{}
	if key == "" || len(key) > 128 || err != nil || match != builderETag(int32(expected)) || expected < 1 || !decodeBuilderSession(w, r, &input) { //nolint:gosec // parsed as 32-bit above
		builderSessionError(w, BuilderSession{}, errBuilderSessionInput)
		return
	}
	if s.opts.PlanEngine == nil {
		builderSessionError(w, BuilderSession{}, errors.New("unavailable"))
		return
	}
	result, err := s.PlanBuilderSession(r.Context(), owner, id, int32(expected), key) //nolint:gosec // parsed as 32-bit above
	builderSessionError(w, result, err)
}

func derivedPlanKey(label, key string) string {
	sum := sha256.Sum256([]byte(label + "\x00" + key))
	return label + ":" + hex.EncodeToString(sum[:])[:48]
}

// PlanBuilderSession plans from the confirmed brief and publishes either a `plan` block
// (plan_ready) or a `status.error` block (plan_failed). It costs the Learner nothing: no quote,
// reservation or ledger entry. Replaying a key returns the original outcome without a second
// provider call; an unfinished (planning) session may be retried.
func (s *Service) PlanBuilderSession(ctx context.Context, owner, id string, expected int32, key string) (BuilderSession, error) {
	started, err := s.mutateBuilderSession(ctx, owner, id, expected, derivedPlanKey("plan-start", key), fmt.Sprintf("plan-start:%d", expected), true, func(head BuilderSession) (BuilderSession, error) {
		switch head.State {
		case "details", "plan_failed", "planning":
		default:
			return head, errBuilderSessionInput
		}
		if _, _, err := briefFromAnswers(head.Answers, head.CheckpointRevisions); err != nil {
			return head, errBuilderSessionInput
		}
		next := head
		next.State = "planning"
		next.PlanRevision = head.PlanRevision + 1
		next.PlanID = nil
		return next, nil
	})
	if err != nil {
		return started, err
	}
	// A replayed start returns an old snapshot; a finished or superseded plan is returned as is.
	head, err := s.LoadBuilderSession(ctx, owner, id)
	if err != nil {
		return started, err
	}
	if head.State != "planning" || head.PlanRevision != started.PlanRevision {
		return head, nil
	}
	brief, briefRevision, err := briefFromAnswers(head.Answers, head.CheckpointRevisions)
	if err != nil {
		return head, errBuilderSessionInput
	}
	// The result is persisted even when the caller disconnects, so the session never sticks.
	work, cancel := context.WithTimeout(context.WithoutCancel(ctx), 80*time.Second)
	defer cancel()
	planID, outcomeErr := s.runBuilderPlan(work, owner, head, brief, briefRevision, key)
	return s.mutateBuilderSession(work, owner, id, head.Revision, derivedPlanKey("plan-result", key), fmt.Sprintf("plan-result:%d:%s:%v", head.PlanRevision, planID, outcomeErr), true, func(h BuilderSession) (BuilderSession, error) {
		return s.finishBuilderPlan(work, owner, h, planID, briefRevision, outcomeErr)
	})
}

// runBuilderPlan reserves free-usage capacity (CB17) before the single provider call. A rejection
// or an unconfigured limit starts no provider call and keeps every stored plan.
func (s *Service) runBuilderPlan(ctx context.Context, owner string, head BuilderSession, brief Brief, briefRevision int32, key string) (string, error) {
	limits, ok := s.builderLimits()
	if !ok {
		return "", planFailure("unavailable")
	}
	reservation, err := limits.Reserve(ctx, BuilderWorkPlan, owner, head.SessionID, key)
	if err != nil {
		var limit *LimitError
		if errors.As(err, &limit) {
			return "", limit
		}
		return "", planFailure("unavailable")
	}
	defer func() { _ = reservation.Release(context.WithoutCancel(ctx)) }()
	return s.generateBuilderPlan(ctx, owner, head, brief, briefRevision, limits.PlanBounds())
}

type planFailure string

func (f planFailure) Error() string { return string(f) }

// generateBuilderPlan calls the Engine once (it bounds its own repair or fallback) and stores the
// validated plan. A nil error means plan `planID` is stored; otherwise a fixed failure reason.
func (s *Service) generateBuilderPlan(ctx context.Context, owner string, head BuilderSession, brief Brief, briefRevision int32, bounds *enginev1.CourseBriefLimits) (string, error) {
	lessons, _, _, err := planScope(brief)
	if err != nil {
		return "", planFailure("invalid_response")
	}
	resp, err := s.opts.PlanEngine.PlanCourse(ctx, &enginev1.PlanCourseRequest{SessionId: head.SessionID, PlanRevision: uint32(head.PlanRevision), Brief: brief.proto(), EstimatePolicyVersion: EstimatePolicyVersion, LessonCount: uint32(lessons), Limits: bounds}) //nolint:gosec // bounded revisions and counts
	if resp != nil {
		s.attemptEvents(ctx, owner, "course_plan", "none", resp.GetAttempts())
	}
	switch {
	case errors.Is(ctx.Err(), context.DeadlineExceeded) || errors.Is(err, context.DeadlineExceeded):
		return "", planFailure("timeout")
	case err != nil || resp == nil || resp.GetUnavailable():
		return "", planFailure("unavailable")
	}
	units, rationale := planFromProto(resp)
	if validateBuilderPlan(brief, units, rationale) != nil || resp.GetLessonCount() != uint32(lessons) { //nolint:gosec // bounded
		return "", planFailure("invalid_response")
	}
	briefJSON, _ := json.Marshal(brief)
	unitsJSON, _ := json.Marshal(units)
	rationaleJSON, _ := json.Marshal(rationale)
	var planID string
	err = s.opts.Pool.QueryRow(ctx, `INSERT INTO builder_plans(session_id, learner_id, plan_revision, brief_revision, estimate_policy_version, brief, units, rationale, unit_count, lesson_count)
VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7,$8,$9,$10)
ON CONFLICT (session_id, plan_revision) DO UPDATE SET plan_revision=EXCLUDED.plan_revision RETURNING id::text`,
		head.SessionID, owner, head.PlanRevision, briefRevision, EstimatePolicyVersion, briefJSON, unitsJSON, rationaleJSON, len(units), lessons).Scan(&planID)
	if err != nil {
		return "", planFailure("unavailable")
	}
	return planID, nil
}

func (s *Service) finishBuilderPlan(ctx context.Context, owner string, head BuilderSession, planID string, briefRevision int32, outcome error) (BuilderSession, error) {
	if head.State != "planning" {
		return head, errBuilderSessionInput
	}
	revision := uint32(head.Revision) + 1 //nolint:gosec // positive revision
	rev := head.PlanRevision
	next := head
	var block BuilderBlock
	var turnID string
	if outcome == nil {
		plan, err := s.LoadBuilderPlan(ctx, owner, head.SessionID, planID)
		if err != nil || plan.PlanRevision != head.PlanRevision {
			return head, errBuilderSessionInput
		}
		turnID = fmt.Sprintf("turn-plan-%d-ready", rev)
		block = BuilderBlock{BlockID: fmt.Sprintf("block-plan-%d", rev), Type: "plan", PayloadVersion: 1, Payload: map[string]any{
			"plan_revision": rev, "brief_revision": briefRevision, "outline_ref": "outlines/" + planID, "unit_count": plan.UnitCount, "lesson_count": plan.LessonCount,
			"steps":     builderPlanSteps(),
			"rationale": "- " + strings.Join(plan.Rationale, "\n- "),
		}, Actions: []BuilderAction{
			{ActionID: fmt.Sprintf("action-plan-%d-create", rev), Kind: "create_course", ExpectedSessionRevision: revision, TargetIDs: []string{planID}},
			{ActionID: fmt.Sprintf("action-plan-%d-change", rev), Kind: "change_details", ExpectedSessionRevision: revision, TargetIDs: []string{}},
		}}
		next.State, next.PlanID = "plan_ready", &planID
	} else {
		reason := "unavailable"
		var failure planFailure
		var limit *LimitError
		var retryAfter any
		switch {
		case errors.As(outcome, &limit):
			reason = "limit_exceeded"
			if limit.RetryAfterSeconds != nil {
				retryAfter = *limit.RetryAfterSeconds
			}
		case errors.As(outcome, &failure):
			reason = string(failure)
		}
		retry := fmt.Sprintf("action-plan-%d-retry", rev)
		turnID = fmt.Sprintf("turn-plan-%d-failed", rev)
		block = BuilderBlock{BlockID: fmt.Sprintf("block-plan-%d", rev), Type: "status.error", PayloadVersion: 1, Payload: map[string]any{
			"job_id": nil, "reason_code": reason, "safe_checkpoint_ids": []any{}, "retry_action_id": retry, "retry_after_seconds": retryAfter,
		}, Actions: []BuilderAction{
			{ActionID: retry, Kind: "retry_plan", ExpectedSessionRevision: revision, TargetIDs: []string{}},
			{ActionID: fmt.Sprintf("action-plan-%d-change", rev), Kind: "change_details", ExpectedSessionRevision: revision, TargetIDs: []string{}},
		}}
		next.State, next.PlanID = "plan_failed", nil
		if limit != nil {
			// A rejected attempt leaves earlier stored plans usable: the newest one stays the head plan.
			var previous string
			if err := s.opts.Pool.QueryRow(ctx, `SELECT id::text FROM builder_plans WHERE session_id=$1::uuid AND learner_id=$2::uuid AND plan_revision<$3 ORDER BY plan_revision DESC LIMIT 1`, head.SessionID, owner, head.PlanRevision).Scan(&previous); err == nil {
				next.PlanID = &previous
			}
		}
	}
	owns := func(kind, id string) bool {
		switch kind {
		case "session_id":
			return id == head.SessionID
		case "outline_ref":
			return id == "outlines/"+planID
		case "action_target":
			return id == planID
		}
		return false
	}
	turn, err := NewBuilderTurn(head.SessionID, revision, turnID, []BuilderBlock{block}, owns)
	if err != nil {
		return head, errBuilderSessionInput
	}
	next.Turns = append(append([]BuilderTurn{}, head.Turns...), *turn)
	return next, nil
}
