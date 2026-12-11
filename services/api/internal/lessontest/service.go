// Package lessontest implements gated lesson generation, player delivery, and test grading.
package lessontest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/datamonsterr/duolify/services/api/internal/sse"
	"log/slog"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/analytics"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/credits"
	"github.com/datamonsterr/duolify/services/api/internal/gamification"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/datamonsterr/duolify/services/api/internal/pricing"
	"github.com/datamonsterr/duolify/services/api/internal/steering"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/riverqueue/river"
	"github.com/riverqueue/river/riverdriver/riverpgxv5"
	"google.golang.org/protobuf/encoding/protojson"
)

// LessonEngine executes lesson generation via engine gRPC.
type LessonEngine interface {
	GenerateLesson(ctx context.Context, req *enginev1.GenerateLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error)
}

// CastPinner pins and reads immutable per-job Casts.
type CastPinner interface {
	PinJobCastTx(ctx context.Context, tx pgx.Tx, owner, course, jobKey string) (characters.LessonCastSnapshot, error)
	SnapshotTx(ctx context.Context, q interface {
		QueryRow(context.Context, string, ...any) pgx.Row
	}, owner, course, jobKey string) (characters.LessonCastSnapshot, error)
}

// Options configures the LessonTest service.
type Options struct {
	Pool                *pgxpool.Pool
	Engine              LessonEngine
	Financial           *credits.Service
	Events              analytics.Events
	Casts               CastPinner
	Objects             player.GeneratedWriter
	AssetOrigin         string
	MinGap              int
	MaxVariantsPerTopic int
	MaxVariantsPerTest  int
	SessionTTL          time.Duration
	// ReviewQuestionsDisabled is the REVIEW_QUESTIONS_ENABLED=false kill switch; the zero value keeps review on.
	ReviewQuestionsDisabled bool
	// LessonLengthDisabled defaults legacy unbound jobs to medium; length-bound queued jobs keep their terms.
	LessonLengthDisabled bool
	Now                  func() time.Time
}

// Service manages lesson generation, player delivery, and gated testing.
type Service struct {
	opts Options
}

func (s *Service) now() time.Time {
	if s.opts.Now != nil {
		return s.opts.Now()
	}
	return time.Now()
}

// New creates a new lessontest Service.
func New(opts Options) *Service {
	return &Service{opts: opts}
}

// GeneratedRegions projects a generated Slide's regions into the Slide manifest shape.
func GeneratedRegions(slide *enginev1.Slide) []player.Region {
	if len(slide.GetRegions()) == 0 {
		return nil
	}
	out := make([]player.Region, 0, len(slide.Regions))
	for _, r := range slide.Regions {
		region := player.Region{ID: r.GetRegionId(), Role: strings.ToLower(strings.TrimPrefix(r.GetRole().String(), "REGION_ROLE_")), Description: r.GetDescription()}
		if b := r.GetBox(); b != nil {
			region.Box = player.RegionBox{X: b.X, Y: b.Y, W: b.W, H: b.H}
		}
		if w := r.GetWindow(); w != nil {
			region.Window = &player.RegionWindow{StartMS: int(w.StartMs), EndMS: int(w.EndMs)}
		}
		out = append(out, region)
	}
	return out
}

func generatedTimeline(slide *enginev1.Slide) []player.MotionStep {
	var steps []player.MotionStep
	for _, step := range slide.GetTimeline() {
		var at json.RawMessage
		switch timing := step.GetAt().(type) {
		case *enginev1.MotionStep_AtMs:
			at = json.RawMessage(fmt.Sprintf("%d", timing.AtMs))
		case *enginev1.MotionStep_CueWordIndex:
			at = json.RawMessage(fmt.Sprintf(`{"cue":%d}`, timing.CueWordIndex))
		}
		steps = append(steps, player.MotionStep{At: at, Target: step.GetTarget(), Effect: strings.ToLower(strings.TrimPrefix(step.GetEffect().String(), "MOTION_EFFECT_")), Dur: step.GetDur()})
	}
	return steps
}

// ValidateGeneratedLesson ensures slides and test questions conform to contract and Motion HTML constraints.
func ValidateGeneratedLesson(lesson *enginev1.Lesson) error {
	return validateGeneratedLesson(lesson, validSlideRoot)
}

// ValidateCompiledLesson takes a Lesson whose HTML came from the Studio compiler.
// Callers must establish that provenance independently of the HTML bytes.
func ValidateCompiledLesson(lesson *enginev1.Lesson) error {
	return validateGeneratedLesson(lesson, validCompiledSlideRoot)
}

func validateGeneratedLesson(lesson *enginev1.Lesson, validRoot func(string) bool) error {
	if lesson == nil {
		return errors.New("lesson is nil")
	}
	if len(lesson.Slides) == 0 {
		return errors.New("lesson has no slides")
	}
	taughtTopics := make(map[string]bool)
	for i, slide := range lesson.Slides {
		if slide == nil {
			return fmt.Errorf("slide %d is nil", i)
		}
		if slide.SlideId == "" {
			return fmt.Errorf("slide %d has empty slide_id", i)
		}
		if slide.DurationMs <= 0 {
			return fmt.Errorf("slide %d has non-positive duration_ms: %d", i, slide.DurationMs)
		}
		if strings.TrimSpace(slide.Narration) == "" {
			return fmt.Errorf("slide %d has empty narration", i)
		}
		if !validRoot(slide.Html) {
			return fmt.Errorf("slide %d HTML missing slide root", i)
		}
		if strings.Contains(strings.ToLower(slide.Html), "<script") && !validStudioPracticeRuntime(slide.Html) {
			return fmt.Errorf("slide %d HTML contains forbidden script element", i)
		}
		if len(slide.TopicIds) == 0 {
			return fmt.Errorf("slide %d has no taught topic_ids", i)
		}
		// Regions are re-validated at the trust boundary: invalid ones fail the job before
		// settlement, so the reservation is released and nothing is published.
		if player.ValidateRegions(GeneratedRegions(slide), int(slide.DurationMs)) != nil {
			return fmt.Errorf("slide %d has invalid regions", i)
		}
		if player.ValidateTimeline(generatedTimeline(slide), int(slide.DurationMs), slide.Narration) != nil {
			return fmt.Errorf("slide %d has invalid timeline", i)
		}
		for _, t := range slide.TopicIds {
			if strings.TrimSpace(t) != "" {
				taughtTopics[t] = true
			}
		}
	}
	if len(lesson.Test) == 0 {
		return errors.New("lesson test has no questions")
	}
	questionsByTopic := make(map[string]*enginev1.Question)
	for i, q := range lesson.Test {
		if q == nil {
			return fmt.Errorf("question %d is nil", i)
		}
		if q.QuestionId == "" {
			return fmt.Errorf("question %d has empty question_id", i)
		}
		if strings.TrimSpace(q.TopicId) == "" {
			return fmt.Errorf("question %d has empty topic_id", i)
		}
		if !taughtTopics[q.TopicId] {
			return fmt.Errorf("question %d topic_id %q is not taught by any slide", i, q.TopicId)
		}
		if strings.TrimSpace(q.Prompt) == "" {
			return fmt.Errorf("question %d has empty prompt", i)
		}
		if len(q.Choices) < 2 {
			return fmt.Errorf("question %d has fewer than 2 choices", i)
		}
		uniqueChoices := make(map[string]bool)
		for j, c := range q.Choices {
			trimmed := strings.TrimSpace(c)
			if trimmed == "" {
				return fmt.Errorf("question %d choice %d is empty", i, j)
			}
			norm := strings.ToLower(trimmed)
			if uniqueChoices[norm] {
				return fmt.Errorf("question %d choice %d is a duplicate: %q", i, j, c)
			}
			uniqueChoices[norm] = true
		}
		if int(q.AnswerIndex) >= len(q.Choices) {
			return fmt.Errorf("question %d answer_index %d out of bounds (choices count: %d)", i, q.AnswerIndex, len(q.Choices))
		}
		if strings.TrimSpace(q.Explanation) == "" {
			return fmt.Errorf("question %d has empty explanation", i)
		}
		if questionsByTopic[q.TopicId] != nil {
			return fmt.Errorf("question %d duplicates topic_id %q", i, q.TopicId)
		}
		questionsByTopic[q.TopicId] = q
	}

	// Validate variant pool if present
	for _, pool := range lesson.VariantPool {
		if pool == nil {
			continue
		}
		if !taughtTopics[pool.TopicId] {
			return fmt.Errorf("variant pool topic %q is not taught by any slide", pool.TopicId)
		}
		sourceQ := questionsByTopic[pool.TopicId]
		if sourceQ == nil {
			return fmt.Errorf("variant pool topic %q has no source question in test", pool.TopicId)
		}
		seenVariantPrompts := make(map[string]bool)
		for vi, v := range pool.Variants {
			if v == nil {
				return fmt.Errorf("variant %d for topic %q is nil", vi, pool.TopicId)
			}
			if strings.TrimSpace(v.Prompt) == "" {
				return fmt.Errorf("variant %d for topic %q has empty prompt", vi, pool.TopicId)
			}
			if strings.EqualFold(strings.TrimSpace(v.Prompt), strings.TrimSpace(sourceQ.Prompt)) {
				return fmt.Errorf("variant %d for topic %q prompt must differ from source question", vi, pool.TopicId)
			}
			normPrompt := strings.ToLower(strings.TrimSpace(v.Prompt))
			if seenVariantPrompts[normPrompt] {
				return fmt.Errorf("variant %d for topic %q prompt duplicate of earlier variant", vi, pool.TopicId)
			}
			seenVariantPrompts[normPrompt] = true

			if len(v.Choices) < 2 {
				return fmt.Errorf("variant %d for topic %q has fewer than 2 choices", vi, pool.TopicId)
			}
			vChoices := make(map[string]bool)
			for j, c := range v.Choices {
				trimmed := strings.TrimSpace(c)
				if trimmed == "" {
					return fmt.Errorf("variant %d choice %d is empty", vi, j)
				}
				norm := strings.ToLower(trimmed)
				if vChoices[norm] {
					return fmt.Errorf("variant %d choice %d duplicate: %q", vi, j, c)
				}
				vChoices[norm] = true
			}
			if int(v.AnswerIndex) >= len(v.Choices) {
				return fmt.Errorf("variant %d answer_index out of bounds", vi)
			}
			if strings.TrimSpace(v.Explanation) == "" {
				return fmt.Errorf("variant %d explanation is empty", vi)
			}
		}
	}
	return nil
}

// MapQuestionsToTopics maps each question to a topic (E4-01 fallback, replaced in E4-02 with engine-generated topic_ids).
func MapQuestionsToTopics(questions []*enginev1.Question) map[string]string {
	topics := make(map[string]string, len(questions))
	for _, q := range questions {
		if q != nil && q.QuestionId != "" {
			if q.TopicId != "" {
				topics[q.QuestionId] = q.TopicId
			} else {
				topics[q.QuestionId] = fmt.Sprintf("topic_%s", q.QuestionId)
			}
		}
	}
	return topics
}

// ReorderChoices cyclically shifts choices and calculates the updated answer index.
func ReorderChoices(choices []string, answerIndex int) ([]string, int) {
	n := len(choices)
	if n <= 1 {
		return choices, answerIndex
	}
	reordered := make([]string, n)
	for i := 0; i < n; i++ {
		reordered[i] = choices[(i+1)%n]
	}
	newIndex := (answerIndex - 1 + n) % n
	return reordered, newIndex
}

var appVersionRegex = regexp.MustCompile(`^[A-Za-z0-9_.+-]+$`)

var opKeyRegex = regexp.MustCompile(`^[A-Za-z0-9_-]{1,100}$`)

// ValidateOperationKey checks that an answer operation key conforms to format requirements.
func ValidateOperationKey(key string) error {
	if !opKeyRegex.MatchString(key) {
		return errors.New("invalid operation key")
	}
	return nil
}

// ReorderQuestions permutes questions for a newly ordered session when abandoned.
func ReorderQuestions(questions []PublicQuestion) []PublicQuestion {
	n := len(questions)
	if n <= 1 {
		return questions
	}
	reordered := make([]PublicQuestion, n)
	for i := 0; i < n; i++ {
		reordered[i] = questions[(i+1)%n]
	}
	return reordered
}

// PublicQuestion is the client-facing test question schema excluding answer key and explanation.
type PublicQuestion struct {
	QuestionID string   `json:"question_id"`
	TopicID    string   `json:"topic_id"`
	Prompt     string   `json:"prompt"`
	Choices    []string `json:"choices"`
	VariantOf  string   `json:"variant_of,omitempty"`
	IsVariant  bool     `json:"is_variant,omitempty"`
	// Kind is "review" for a non-gating question from an earlier Lesson; empty for the Lesson's own test.
	Kind string `json:"kind,omitempty"`
}

// queuedQuestion retains the private, exact source of a single-use public queue id.
type queuedQuestion struct {
	PublicQuestion
	SourceID   string `json:"source_id"`
	OriginalID string `json:"original_id"`
	// SourceLessonID is the earlier Lesson a review question was drawn from.
	SourceLessonID string `json:"source_lesson_id,omitempty"`
}

func publicQueue(queue []queuedQuestion) []PublicQuestion {
	out := make([]PublicQuestion, 0, len(queue))
	for _, q := range queue {
		out = append(out, q.PublicQuestion)
	}
	return out
}

func testAppVersion(r *http.Request) string {
	version := r.Header.Get("X-App-Version")
	if version == "" || len(version) > 100 || !appVersionRegex.MatchString(version) {
		return "unknown"
	}
	return version
}

// ToPublicQuestion transforms an engine question into a client-safe public question.
func ToPublicQuestion(q *enginev1.Question, topicID string) PublicQuestion {
	return PublicQuestion{
		QuestionID: q.QuestionId,
		TopicID:    topicID,
		Prompt:     q.Prompt,
		Choices:    q.Choices,
	}
}

// InsertSpacedVariant inserts a retry variant into the remaining questions queue
// after minGap questions when enough questions remain, or at the end if fewer remain.
func InsertSpacedVariant(remaining []PublicQuestion, variant PublicQuestion, minGap int) []PublicQuestion {
	if minGap <= 0 {
		minGap = 2
	}
	if len(remaining) == 0 {
		return []PublicQuestion{variant}
	}
	insertIdx := minGap
	if insertIdx > len(remaining) {
		insertIdx = len(remaining)
	}
	res := make([]PublicQuestion, 0, len(remaining)+1)
	res = append(res, remaining[:insertIdx]...)
	res = append(res, variant)
	res = append(res, remaining[insertIdx:]...)
	return res
}

// AnswerRecord records a single question topic and answer correctness.
type AnswerRecord struct {
	TopicID string
	Correct bool
}

// ExtractWeakTopics extracts unique topic IDs that were answered incorrectly, in order of first failure.
func ExtractWeakTopics(answers []AnswerRecord) []string {
	var weak []string
	seen := make(map[string]bool)
	for _, a := range answers {
		if !a.Correct && strings.TrimSpace(a.TopicID) != "" {
			if !seen[a.TopicID] {
				seen[a.TopicID] = true
				weak = append(weak, a.TopicID)
			}
		}
	}
	return weak
}

// FormatLessonSummary formats a completed lesson summary including weak topics.
func FormatLessonSummary(title string, weakTopics []string, firstTryCorrect, variantsServed int) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Lesson: %s\n", title)
	fmt.Fprintf(&b, "Score: %d first-try correct, %d retry variants served.\n", firstTryCorrect, variantsServed)
	if len(weakTopics) > 0 {
		fmt.Fprintf(&b, "Weak topics: %s\n", strings.Join(weakTopics, ", "))
	}
	return b.String()
}

// LessonHistoryEntry represents a completed lesson summary item with completion timestamp.
type LessonHistoryEntry struct {
	LessonTitle   string
	CompletedUnix int64
	Summary       string
}

// OrderHistoryOldestFirst sorts lesson history items oldest first and returns their summary strings.
func OrderHistoryOldestFirst(items []LessonHistoryEntry) []string {
	sorted := make([]LessonHistoryEntry, len(items))
	copy(sorted, items)
	sort.Slice(sorted, func(i, j int) bool {
		return sorted[i].CompletedUnix < sorted[j].CompletedUnix
	})
	res := make([]string, len(sorted))
	for i, item := range sorted {
		res[i] = item.Summary
	}
	return res
}

// River queue and worker definitions
type lessonGenerationArgs struct {
	ID string `json:"id"`
}

func (lessonGenerationArgs) Kind() string { return "lesson_generation" }

type lessonGenerationWorker struct {
	river.WorkerDefaults[lessonGenerationArgs]
	service *Service
}

func (w *lessonGenerationWorker) Work(ctx context.Context, j *river.Job[lessonGenerationArgs]) error {
	return w.service.RunLessonGeneration(ctx, j.Args.ID)
}

// LessonQueue configures the River queue client for lessons.
func (s *Service) LessonQueue(logger *slog.Logger) (*river.Client[pgx.Tx], error) {
	workers := river.NewWorkers()
	river.AddWorker(workers, &lessonGenerationWorker{service: s})
	return river.NewClient(riverpgxv5.New(s.opts.Pool), &river.Config{
		Logger:                 logger,
		Workers:                workers,
		Queues:                 map[string]river.QueueConfig{"lessons": {MaxWorkers: 4}},
		LeaderElectionDisabled: true,
	})
}

// RunLessonGeneration executes the background generation job.
func (s *Service) RunLessonGeneration(ctx context.Context, id string) error {
	conn, err := s.opts.Pool.Acquire(ctx)
	if err != nil {
		return err
	}
	defer conn.Release()

	var locked bool
	if err = conn.QueryRow(ctx, `SELECT pg_try_advisory_lock(hashtextextended($1, 401))`, id).Scan(&locked); err != nil {
		return err
	}
	if !locked {
		return river.JobSnooze(time.Second)
	}
	defer func() {
		unlockCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		// Best effort: a failed unlock is harmless because closing/releasing the session drops the lock.
		_, _ = conn.Exec(unlockCtx, `SELECT pg_advisory_unlock(hashtextextended($1, 401))`, id)
	}()

	var owner, courseID, lessonID, quoteID, state, reservation, failureCode string
	var checkpoint []byte
	err = s.opts.Pool.QueryRow(ctx, `
		SELECT learner_id::text, course_id::text, lesson_id::text, quote_id::text, state, COALESCE(reservation_id::text, ''), COALESCE(error_code, ''), result_checkpoint
		FROM lesson_generations WHERE id=$1::uuid`, id).Scan(&owner, &courseID, &lessonID, &quoteID, &state, &reservation, &failureCode, &checkpoint)
	if errors.Is(err, pgx.ErrNoRows) || state == "completed" || state == "failed" {
		return nil
	}
	if err != nil {
		return err
	}

	planPresent := false
	fail := func(code string, cause error) error {
		finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer cancel()
		return errors.Join(cause, s.failGeneration(credits.WithLessonPlanPresent(finishCtx, planPresent), owner, id, reservation, code))
	}
	if failureCode != "" {
		return fail(failureCode, nil)
	}
	if len(checkpoint) > 0 {
		var saved generationCheckpoint
		if err := json.Unmarshal(checkpoint, &saved); err != nil {
			return fail("checkpoint_invalid", err)
		}
		var lesson enginev1.Lesson
		if err := protojson.Unmarshal(saved.Lesson, &lesson); err != nil {
			return fail("checkpoint_invalid", err)
		}
		if err := ValidateGeneratedLesson(&lesson); err != nil {
			return fail("checkpoint_invalid", err)
		}
		return s.completeGeneration(ctx, owner, courseID, lessonID, id, reservation, &lesson, saved)
	}
	// A process may have died after starting a provider. Never repeat an untracked
	// paid call: release customer funds and conservatively account for the held USD.
	if state == "generating" || state == "validated" {
		return fail("generation_interrupted", errors.New("generation interrupted before checkpoint"))
	}

	if state == "queued" {
		quoted, quoteErr := pricing.ReadQuote(ctx, s.opts.Pool, owner, quoteID)
		if quoteErr != nil {
			if errors.Is(quoteErr, pgx.ErrNoRows) || pricing.IsInvalidQuote(quoteErr) {
				return fail("quote_unavailable", fmt.Errorf("lesson quote: %w", quoteErr))
			}
			return fmt.Errorf("lesson quote: %w", quoteErr)
		}
		if quoted.Action != "lesson_content" {
			return fail("quote_unavailable", errors.New("generation quote is not lesson_content"))
		}
		lessonLength := quoted.Input.LessonLength
		if lessonLength != "" {
			if !pricing.ValidLessonLength(lessonLength) {
				return fail("quote_price_mismatch", errors.New("lesson quote has an invalid bound length"))
			}
		} else {
			if err = s.opts.Pool.QueryRow(ctx, `SELECT lesson_length FROM courses WHERE id=$1::uuid`, courseID).Scan(&lessonLength); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return fail("quote_unavailable", fmt.Errorf("course lesson length: %w", err))
				}
				return fmt.Errorf("course lesson length: %w", err)
			}
			if s.opts.LessonLengthDisabled {
				lessonLength = "medium"
			}
			var rawConfig []byte
			if err = s.opts.Pool.QueryRow(ctx, `SELECT config FROM pricing_versions WHERE version=$1`, quoted.PricingVersion).Scan(&rawConfig); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return fail("quote_unavailable", fmt.Errorf("lesson quote pricing version: %w", err))
				}
				return fmt.Errorf("lesson quote pricing version: %w", err)
			}
			quoteConfig, parseErr := pricing.Parse(rawConfig)
			if parseErr != nil {
				return fail("quote_unavailable", fmt.Errorf("lesson quote pricing config: %w", parseErr))
			}
			if !pricing.QuoteCoversLessonLength(quoteConfig, quoted, lessonLength) {
				return fail("quote_price_mismatch", errors.New("legacy lesson quote no longer covers the effective lesson length"))
			}
		}
		job, e := s.opts.Financial.ReserveAction(ctx, owner, quoteID, "lesson_content")
		if e != nil || job.State != "reserved" {
			return fail("insufficient_credits", fmt.Errorf("reserve credits failed: %w", e))
		}
		reservation = job.ID
		if _, err = s.opts.Pool.Exec(ctx, `UPDATE lesson_generations SET reservation_id=$2::uuid, state='generating' WHERE id=$1::uuid`, id, reservation); err != nil {
			return err
		}

		limits, e := s.opts.Financial.Limits(ctx, owner, reservation, "lesson_content")
		if e != nil {
			return fail("limits_error", fmt.Errorf("limits error: %w", e))
		}
		if e = s.opts.Financial.Claim(ctx, owner, reservation); e != nil {
			return fail("claim_error", fmt.Errorf("claim error: %w", e))
		}
		var authoredID, title, goal string
		var pos int
		var planJSON []byte
		err = s.opts.Pool.QueryRow(ctx, `SELECT authored_id, title, goal, position, plan FROM course_lesson_stubs WHERE id=$1::uuid`, lessonID).Scan(&authoredID, &title, &goal, &pos, &planJSON)
		if err != nil {
			return fail("lesson_not_found", fmt.Errorf("lesson not found: %w", err))
		}
		var plan *enginev1.LessonPlan
		if planJSON != nil {
			plan = new(enginev1.LessonPlan)
			if err := protojson.Unmarshal(planJSON, plan); err != nil {
				return fail("invalid_lesson_plan", errors.New("invalid stored lesson plan"))
			}
		}

		// Build CourseOutline
		var courseTitle, courseDesc string
		if err = s.opts.Pool.QueryRow(ctx, `SELECT title, description FROM courses WHERE id=$1::uuid`, courseID).Scan(&courseTitle, &courseDesc); err != nil {
			return fail("course_unavailable", fmt.Errorf("course lookup: %w", err))
		}
		outline := &enginev1.CourseOutline{
			CourseId:    courseID,
			Title:       courseTitle,
			Description: courseDesc,
		}

		type unitInfo struct {
			id    string
			title string
		}
		var unitsList []unitInfo
		uRows, uErr := s.opts.Pool.Query(ctx, `SELECT id::text, title FROM course_units WHERE course_id=$1::uuid AND archived_at IS NULL ORDER BY position ASC`, courseID)
		if uErr == nil {
			for uRows.Next() {
				var ui unitInfo
				if uRows.Scan(&ui.id, &ui.title) == nil {
					unitsList = append(unitsList, ui)
				}
			}
			uRows.Close()
		}

		for _, ui := range unitsList {
			uProto := &enginev1.Unit{
				UnitId: ui.id,
				Title:  ui.title,
			}
			lRows, lErr := s.opts.Pool.Query(ctx, `SELECT authored_id, title, goal FROM course_lesson_stubs WHERE unit_id=$1::uuid ORDER BY position ASC`, ui.id)
			if lErr == nil {
				for lRows.Next() {
					var lAuthID, lTitle, lGoal string
					if lRows.Scan(&lAuthID, &lTitle, &lGoal) == nil {
						uProto.Lessons = append(uProto.Lessons, &enginev1.LessonRef{
							LessonId: lAuthID,
							Title:    lTitle,
							Goal:     lGoal,
						})
					}
				}
				lRows.Close()
			}
			outline.Units = append(outline.Units, uProto)
		}

		// Build LearnerProfile
		learner := &enginev1.LearnerProfile{LearnerId: owner}
		var dailyM, dailyX int32
		var remEn bool
		profileErr := s.opts.Pool.QueryRow(ctx, `
			SELECT locale, background, goal, level, topic, time_zone,
			       COALESCE(daily_minutes,0), COALESCE(daily_xp,0), COALESCE(reminder_enabled,false), COALESCE(reminder_time,'')
			FROM learner_profiles WHERE learner_id=$1::uuid`, owner).Scan(
			&learner.Locale,
			&learner.Background,
			&learner.Goals,
			&learner.Level,
			&learner.Topic,
			&learner.TimeZone,
			&dailyM,
			&dailyX,
			&remEn,
			&learner.ReminderTime,
		)
		// A missing profile row is a legitimate empty profile; any other failure must not
		// silently generate a paid lesson for an empty one.
		if profileErr != nil && !errors.Is(profileErr, pgx.ErrNoRows) {
			return fail("profile_unavailable", fmt.Errorf("learner profile: %w", profileErr))
		}
		if dailyM > 0 {
			learner.DailyMinutes = uint32(dailyM)
		}
		if dailyX > 0 {
			learner.DailyXp = uint32(dailyX)
		}
		learner.ReminderEnabled = remEn

		// Per-course level override lives on course_enrollments; read it through the
		// same effective-profile source the tutor chat uses.
		eff, effErr := courses.New(courses.Options{Pool: s.opts.Pool}).EffectiveProfile(ctx, owner, courseID)
		if effErr != nil {
			return fail("profile_unavailable", fmt.Errorf("effective profile: %w", effErr))
		}
		if eff.GetLevel() != "" {
			learner.Level = eff.GetLevel()
		}

		// Build History: completed lesson summaries oldest first
		var history []string
		hRows, hErr := s.opts.Pool.Query(ctx, `
			SELECT summary FROM lesson_completion_summaries
			WHERE learner_id=$1::uuid AND course_id=$2::uuid
			ORDER BY completed_at ASC`, owner, courseID)
		if hErr == nil {
			for hRows.Next() {
				var sText string
				if hRows.Scan(&sText) == nil {
					history = append(history, sText)
				}
			}
			hRows.Close()
		}

		req := &enginev1.GenerateLessonRequest{
			LessonLength: lessonLength,
			Outline:      outline,
			Lesson: &enginev1.LessonRef{
				LessonId: authoredID,
				Title:    title,
				Goal:     goal,
				Plan:     plan,
			},
			Learner: learner,
			History: history,
			Limits:  limits,
		}

		instructions, snapshotErr := steering.Snapshot(ctx, s.opts.Pool, owner, id)
		if snapshotErr != nil {
			return fail("instructions_unavailable", snapshotErr)
		}
		req.Instructions = instructions

		var cast *characters.LessonCastSnapshot
		if s.opts.Casts != nil {
			snapshot, castErr := s.opts.Casts.SnapshotTx(ctx, s.opts.Pool, owner, courseID, id)
			if castErr == nil {
				cast = &snapshot
				if req.CharacterPersonasJson, castErr = characters.PersonasJSON(snapshot); castErr != nil {
					return fail("cast_invalid", castErr)
				}
			} else if !errors.Is(castErr, characters.ErrNotFound) {
				return fail("cast_unavailable", castErr)
			}
		}

		planPresent = req.GetLesson().GetPlan() != nil
		callCtx, callCancel := context.WithDeadline(ctx, job.DeadlineAt)
		lesson, attempts, genErr := s.opts.Engine.GenerateLesson(callCtx, req)
		callCancel()

		finishCtx, finishCancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
		defer finishCancel()

		if genErr != nil {
			return fail("generation_failed", fmt.Errorf("engine generate lesson error: %w", genErr))
		}
		if valErr := ValidateGeneratedLesson(lesson); valErr != nil {
			return fail("validation_failed", fmt.Errorf("validate generated lesson error: %w", valErr))
		}
		// Defence in depth at the trust boundary: prompt echo or a weakened test is never delivered.
		if reason := steering.OutputViolation(lesson, instructions); reason != "" {
			steering.New(steering.Options{Events: s.opts.Events}).FlagOutput(owner, courseID, reason)
			return fail("output_rejected", fmt.Errorf("generated lesson rejected: %s", reason))
		}

		if cast != nil {
			for _, slide := range lesson.Slides {
				if segErr := characters.ValidateSegments(slide.Segments, *cast, slide.DurationMs); segErr != nil {
					return fail("validation_failed", fmt.Errorf("validate cast segments: %w", segErr))
				}
			}
		}

		availableTopics := make(map[string]bool)
		for _, pool := range lesson.VariantPool {
			if pool != nil && len(pool.Variants) > 0 {
				availableTopics[pool.TopicId] = true
			}
		}
		for _, question := range lesson.Test {
			if !availableTopics[question.TopicId] {
				return fail("validation_failed", errors.New("validated retry pool required"))
			}
		}

		// Protobuf JSON preserves the timing oneof and can read pre-timeline checkpoints.
		lessonJSON, marshalErr := (protojson.MarshalOptions{UseProtoNames: true, UseEnumNumbers: true}).Marshal(lesson)
		if marshalErr != nil {
			return fail("checkpoint_failed", marshalErr)
		}
		saved := generationCheckpoint{Lesson: lessonJSON, Attempts: attempts, Title: title, PlanPresent: planPresent}
		raw, marshalErr := json.Marshal(saved)
		if marshalErr != nil {
			return fail("checkpoint_failed", marshalErr)
		}
		if _, err = s.opts.Pool.Exec(finishCtx, `UPDATE lesson_generations SET result_checkpoint=$2, state='validated' WHERE id=$1::uuid`, id, raw); err != nil {
			return err
		}
		return s.completeGeneration(finishCtx, owner, courseID, lessonID, id, reservation, lesson, saved)
	}
	return nil
}

type generationCheckpoint struct {
	Lesson      json.RawMessage   `json:"lesson"`
	Attempts    []*enginev1.Usage `json:"attempts"`
	Title       string            `json:"title"`
	PlanPresent bool              `json:"plan_present,omitempty"`
}

func (s *Service) completeGeneration(ctx context.Context, owner, courseID, lessonID, id, reservation string, lesson *enginev1.Lesson, saved generationCheckpoint) error {
	finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	finishCtx = credits.WithLessonPlanPresent(finishCtx, saved.PlanPresent)
	attempts, title := saved.Attempts, saved.Title
	slides := make([]player.GeneratedSlide, 0, len(lesson.Slides))
	for _, slide := range lesson.Slides {
		slides = append(slides, player.GeneratedSlide{ID: slide.SlideId, HTML: slide.Html, DurationMS: int(slide.DurationMs), Narration: slide.Narration, Regions: GeneratedRegions(slide), Timeline: generatedTimeline(slide)})
	}
	// A validated checkpoint survives storage/settlement failures. Never write
	// objects in SettleWith's transaction or repeat the paid generation on retry.
	interactions := player.UsableInteractions(slides, player.InteractionsFromEngine(lesson.Interactions))
	manifestKey, publishErr := player.PublishGenerated(finishCtx, s.opts.Objects, "lessons/generated/"+id, slides, s.opts.AssetOrigin, interactions...)
	if publishErr != nil {
		return fmt.Errorf("publish generated lesson: %w", publishErr)
	}
	var err error
	var appliedIDs []string
	settled, settleErr := s.opts.Financial.SettleWith(finishCtx, owner, reservation, attempts, func(tx pgx.Tx, result credits.Reservation) error {
		if result.State != "settled" {
			return credits.ErrUsage
		}

		// Save generated lesson and its slides / questions in transaction
		manifest := map[string]any{
			"slide_count":    len(lesson.Slides),
			"question_count": len(lesson.Test),
		}
		if len(interactions) > 0 {
			// The grade endpoint reads key ideas and model answers from here, never from the client.
			manifest["interactions"] = interactions
		}
		var cast *characters.LessonCastSnapshot
		if s.opts.Casts != nil {
			if snapshot, castErr := s.opts.Casts.SnapshotTx(finishCtx, tx, owner, courseID, id); castErr == nil {
				cast = &snapshot
				manifest["cast_key"] = id
			} else if !errors.Is(castErr, characters.ErrNotFound) {
				return castErr
			}
		}
		instructions, instructionErr := steering.Snapshot(finishCtx, tx, owner, id)
		if instructionErr != nil {
			return instructionErr
		}
		instructionIDs := make([]string, 0, len(instructions))
		for _, in := range instructions {
			instructionIDs = append(instructionIDs, in.Id)
		}
		manifest["lesson_instruction_ids"] = instructionIDs
		manifestRaw, _ := json.Marshal(manifest)

		var genLessonID string
		if err = tx.QueryRow(finishCtx, `
			INSERT INTO generated_lessons (lesson_stub_id, course_id, learner_id, title, manifest)
			VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)
			ON CONFLICT (lesson_stub_id) DO UPDATE SET title = EXCLUDED.title, manifest = EXCLUDED.manifest
			RETURNING id::text`, lessonID, courseID, owner, title, manifestRaw).Scan(&genLessonID); err != nil {
			return err
		}

		if _, err = tx.Exec(finishCtx, `DELETE FROM lesson_slides WHERE lesson_stub_id = $1::uuid`, lessonID); err != nil {
			return err
		}
		for i, slide := range lesson.Slides {
			topicIDs := slide.TopicIds
			segmentsRaw := []byte("[]")
			if cast != nil {
				segmentsRaw, _ = json.Marshal(characters.ProjectSegments(slide.Segments, *cast))
			}
			if _, err = tx.Exec(finishCtx, `
				INSERT INTO lesson_slides (lesson_stub_id, learner_id, position, slide_id, html, duration_ms, narration, topic_ids, segments)
				VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
				lessonID, owner, i, slide.SlideId, slide.Html, slide.DurationMs, slide.Narration, topicIDs, segmentsRaw); err != nil {
				return err
			}
		}

		if _, err = tx.Exec(finishCtx, `DELETE FROM lesson_questions WHERE lesson_stub_id = $1::uuid`, lessonID); err != nil {
			return err
		}
		for i, q := range lesson.Test {
			choicesRaw, _ := json.Marshal(q.Choices)
			topicID := q.TopicId
			if _, err = tx.Exec(finishCtx, `
				INSERT INTO lesson_questions (lesson_stub_id, learner_id, topic_id, position, prompt, choices, answer_index, explanation, variant_of)
				VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9)`,
				lessonID, owner, topicID, i, q.Prompt, choicesRaw, q.AnswerIndex, q.Explanation, q.VariantOf); err != nil {
				return err
			}
		}

		// Save private retry pools in Postgres
		if _, err = tx.Exec(finishCtx, `DELETE FROM lesson_retry_pools WHERE lesson_stub_id = $1::uuid`, lessonID); err != nil {
			return err
		}
		poolsByTopic := make(map[string][]*enginev1.Question)
		for _, tp := range lesson.VariantPool {
			if tp != nil && tp.TopicId != "" {
				poolsByTopic[tp.TopicId] = tp.Variants
			}
		}

		for _, q := range lesson.Test {
			topicID := q.TopicId
			variants := poolsByTopic[topicID]
			if len(variants) == 0 {
				return errors.New("validated retry pool required")
			}

			variantsRaw, _ := json.Marshal(variants)
			if _, err = tx.Exec(finishCtx, `
				INSERT INTO lesson_retry_pools (lesson_stub_id, learner_id, topic_id, variants)
				VALUES ($1::uuid, $2::uuid, $3, $4)
				ON CONFLICT (lesson_stub_id, topic_id) DO UPDATE SET variants = EXCLUDED.variants`,
				lessonID, owner, topicID, variantsRaw); err != nil {
				return err
			}
		}

		if _, err = tx.Exec(finishCtx, `UPDATE course_lesson_stubs SET status = 'current' WHERE id = $1::uuid`, lessonID); err != nil {
			return err
		}
		if _, err = tx.Exec(finishCtx, `INSERT INTO lesson_manifests(lesson_id,learner_id,version,manifest_key) VALUES($1,$2,1,$3) ON CONFLICT(lesson_id) DO NOTHING`, lessonID, owner, manifestKey); err != nil {
			return err
		}

		appliedIDs, err = steering.ApplyTx(finishCtx, tx, owner, id, lessonID)
		if err != nil {
			return err
		}

		if _, err = tx.Exec(finishCtx, `UPDATE lesson_generations SET state = 'completed', result_checkpoint=NULL WHERE id = $1::uuid`, id); err != nil {
			return err
		}

		return nil
	})
	if settleErr != nil {
		if errors.Is(settleErr, credits.ErrUsage) {
			return errors.Join(settleErr, s.failGeneration(finishCtx, owner, id, reservation, "settle_failed"))
		}
		return settleErr
	}
	if settled.State != "settled" {
		return s.failGeneration(finishCtx, owner, id, reservation, "settle_failed")
	}

	s.emitGenerationAnalytics(finishCtx, owner, courseID, lessonID, lesson, attempts, appliedIDs)

	return nil
}

func (s *Service) emitGenerationAnalytics(ctx context.Context, owner, courseID, lessonID string, lesson *enginev1.Lesson, attempts []*enginev1.Usage, appliedIDs []string) {
	if s.opts.Events == nil {
		return
	}
	for range appliedIDs {
		_ = s.opts.Events.Capture(owner, "course_instruction_applied", map[string]any{"source": "api", "platform": "web", "app_version": "1.0.0", "course_id": courseID, "lesson_id": lessonID})
	}
	var totalDuration int
	for _, slide := range lesson.GetSlides() {
		totalDuration += int(slide.GetDurationMs())
	}
	provider := "engine"
	model := "default"
	if len(attempts) > 0 && attempts[0] != nil {
		provider = attempts[0].Provider
		model = attempts[0].Model
	}
	_ = s.opts.Events.Capture(owner, "lesson_generated", map[string]any{
		"source":      "api",
		"platform":    "web",
		"app_version": "1.0.0",
		"course_id":   courseID,
		"lesson_id":   lessonID,
		"slide_count": len(lesson.GetSlides()),
		"duration_ms": totalDuration,
		"provider":    provider,
		"model":       model,
	})
	if reason := lesson.GetInteractionsUnavailableReason(); reason != "" {
		_ = s.opts.Events.Capture(owner, "interaction_cards_unavailable", map[string]any{
			"source":      "api",
			"platform":    "web",
			"app_version": "1.0.0",
			"course_id":   courseID,
			"lesson_id":   lessonID,
			"reason_code": reason,
		})
	}
	// E15-04: a Lesson generated in a pinned Course copy, paid by the copy's owner.
	if s.opts.Pool != nil {
		var version int
		if copyErr := s.opts.Pool.QueryRow(ctx, `SELECT version FROM course_copies WHERE copy_course_id=$1::uuid AND learner_id=$2::uuid`, courseID, owner).Scan(&version); copyErr == nil {
			_ = s.opts.Events.Capture(owner, "published_lesson_generated_on_demand", map[string]any{
				"source": "api", "platform": "web", "app_version": "1.0.0",
				"course_id": courseID, "lesson_id": lessonID, "version": version,
			})
		}
	}
}

func (s *Service) failGeneration(ctx context.Context, owner, id, reservation, errorCode string) error {
	// Persist cleanup intent before releasing, so a transient ledger failure is resumable.
	if _, err := s.opts.Pool.Exec(ctx, `UPDATE lesson_generations SET error_code=$2 WHERE id=$1::uuid`, id, errorCode); err != nil {
		return err
	}
	if reservation != "" {
		// Release only accepts queued reservations. Settle with no delivered usage also
		// releases running work, retaining its conservative operational cost hold.
		if _, err := s.opts.Financial.Settle(ctx, owner, reservation, nil); err != nil {
			return fmt.Errorf("release failed generation: %w", err)
		}
	}
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `UPDATE lesson_generations SET state='failed', result_checkpoint=NULL WHERE id=$1::uuid`, id); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `UPDATE course_lesson_stubs SET status='ready_to_generate' WHERE id=(SELECT lesson_id FROM lesson_generations WHERE id=$1::uuid) AND status='generating'`, id); err != nil {
		return err
	}
	if err = tx.Commit(ctx); err != nil {
		return err
	}
	if s.opts.Events != nil {
		var courseID, lessonID string
		if err = s.opts.Pool.QueryRow(ctx, `SELECT course_id::text,lesson_id::text FROM lesson_generations WHERE id=$1::uuid`, id).Scan(&courseID, &lessonID); err != nil {
			return err
		}
		_ = s.opts.Events.Capture(owner, "course_generation_failed", map[string]any{"source": "api", "platform": "web", "app_version": "development", "course_id": courseID, "lesson_id": lessonID, "error_code": errorCode})
	}
	return nil
}

// ServeHTTP handles requests for /v1/lessons and /v1/lesson-generations.
func (s *Service) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	path := r.URL.Path

	if strings.HasPrefix(path, "/v1/lesson-generations/") {
		s.handleGeneration(w, r)
		return
	}

	if strings.HasPrefix(path, "/v1/lessons/") {
		s.handleLessons(w, r)
		return
	}

	http.NotFound(w, r)
}

func (s *Service) handleGeneration(w http.ResponseWriter, r *http.Request) {
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}

	sub := strings.TrimPrefix(pathClean(r.URL.Path), "/v1/lesson-generations/")
	parts := strings.Split(sub, "/")
	id := parts[0]
	if !validIDs(id, owner) {
		http.Error(w, `{"error":"generation not found"}`, http.StatusNotFound)
		return
	}

	if len(parts) == 2 && parts[1] == "events" {
		s.streamGenerationEvents(w, r, owner, id)
		return
	}

	if r.Method == http.MethodGet && len(parts) == 1 {
		var state, courseID, lessonID string
		err := s.opts.Pool.QueryRow(r.Context(), `
			SELECT state, course_id::text, lesson_id::text FROM lesson_generations
			WHERE id=$1::uuid AND learner_id=$2::uuid`, id, owner).Scan(&state, &courseID, &lessonID)
		if err != nil {
			http.Error(w, `{"error":"generation not found"}`, http.StatusNotFound)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"id":        id,
			"state":     state,
			"course_id": courseID,
			"lesson_id": lessonID,
		})
		return
	}

	http.NotFound(w, r)
}

func (s *Service) streamGenerationEvents(w http.ResponseWriter, r *http.Request, owner, id string) {
	// An unknown generation is a plain 404, like the creation stream, not an empty event stream.
	var known bool
	if err := s.opts.Pool.QueryRow(r.Context(), `SELECT true FROM lesson_generations WHERE id=$1::uuid AND learner_id=$2::uuid`, id, owner).Scan(&known); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, `{"error":"generation not found"}`, http.StatusNotFound)
		} else {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		}
		return
	}
	sse.Extend(w)
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Accel-Buffering", "no")
	controller := http.NewResponseController(w)
	delay := sse.PollMin
	timer := time.NewTimer(delay)
	defer timer.Stop()
	beat := time.NewTicker(sse.Interval())
	defer beat.Stop()

	previous := ""
	for {
		var state string
		err := s.opts.Pool.QueryRow(r.Context(), `
			SELECT state FROM lesson_generations
			WHERE id=$1::uuid AND learner_id=$2::uuid`, id, owner).Scan(&state)
		if err != nil {
			return
		}

		if state != previous {
			data, _ := json.Marshal(map[string]any{"id": id, "state": state})
			sse.Extend(w)
			if _, err = fmt.Fprintf(w, "event: stage\ndata: %s\n\n", data); err != nil {
				return
			}
			if controller.Flush() != nil {
				return
			}
			previous = state
			delay = sse.PollMin
		}

		if state == "completed" || state == "failed" {
			return
		}

		timer.Reset(delay)
		delay = sse.NextPollDelay(delay)
		select {
		case <-r.Context().Done():
			return
		case <-beat.C:
			if sse.Heartbeat(w) != nil {
				return
			}
		case <-timer.C:
		}
	}
}

func (s *Service) handleLessons(w http.ResponseWriter, r *http.Request) {
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}

	sub := strings.TrimPrefix(pathClean(r.URL.Path), "/v1/lessons/")
	parts := strings.Split(sub, "/")
	lessonID := parts[0]
	if !validIDs(lessonID, owner) {
		http.Error(w, `{"error":"lesson not found"}`, http.StatusNotFound)
		return
	}

	// POST /v1/lessons/{id}/prepare
	if len(parts) == 2 && parts[1] == "prepare" && r.Method == http.MethodPost {
		s.handlePrepare(w, r, owner, lessonID)
		return
	}

	// GET /v1/lessons/{id}
	if len(parts) == 1 && r.Method == http.MethodGet {
		s.handleGetLesson(w, r, owner, lessonID)
		return
	}

	// GET /v1/lessons/{id}/test
	if len(parts) == 2 && parts[1] == "test" && r.Method == http.MethodGet {
		s.handleGetTest(w, r, owner, lessonID)
		return
	}

	// POST /v1/lessons/{id}/test/answer
	if len(parts) == 3 && parts[1] == "test" && parts[2] == "answer" && r.Method == http.MethodPost {
		s.handleAnswerTest(w, r, owner, lessonID)
		return
	}

	// GET /v1/lessons/{id}/test/recap
	if len(parts) == 3 && parts[1] == "test" && parts[2] == "recap" && r.Method == http.MethodGet {
		s.handleRecap(w, r, owner, lessonID)
		return
	}

	http.NotFound(w, r)
}

func (s *Service) handlePrepare(w http.ResponseWriter, r *http.Request, owner, lessonID string) {
	var body struct {
		QuoteID string `json:"quote_id"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.QuoteID == "" {
		http.Error(w, `{"error":"invalid request body"}`, http.StatusBadRequest)
		return
	}
	genID, err := s.Prepare(r.Context(), owner, lessonID, body.QuoteID, nil)
	switch {
	case err == nil:
		writeJSON(w, http.StatusAccepted, map[string]any{"id": genID, "state": "queued"})
	case errors.Is(err, ErrQuoteInvalid):
		http.Error(w, `{"error":"invalid or expired quote"}`, http.StatusConflict)
	case errors.Is(err, ErrLessonNotFound):
		http.Error(w, `{"error":"lesson not found"}`, http.StatusNotFound)
	case errors.Is(err, ErrNotReadyToGenerate):
		http.Error(w, `{"error":"lesson not ready to generate"}`, http.StatusConflict)
	case errors.Is(err, ErrPredecessorNotPassed):
		http.Error(w, `{"error":"predecessor lesson has not been passed"}`, http.StatusConflict)
	case errors.Is(err, ErrGenerationInProgress):
		http.Error(w, `{"error":"lesson generation already in progress"}`, http.StatusConflict)
	default:
		slog.ErrorContext(r.Context(), "prepare lesson failed", "error", err)
		http.Error(w, `{"error":"failed to create generation"}`, http.StatusInternalServerError)
	}
}

func (s *Service) handleGetLesson(w http.ResponseWriter, r *http.Request, owner, lessonID string) {
	ctx := r.Context()
	var title string
	err := s.opts.Pool.QueryRow(ctx, `
		SELECT g.title FROM generated_lessons g JOIN course_lesson_stubs cls ON cls.id=g.lesson_stub_id
		WHERE g.lesson_stub_id=$1::uuid AND g.learner_id=$2::uuid AND cls.status<>'locked'`, lessonID, owner).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"lesson not yet generated"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	rows, err := s.opts.Pool.Query(ctx, `
		SELECT slide_id, html, duration_ms, narration
		FROM lesson_slides
		WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid
		ORDER BY position ASC`, lessonID, owner)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	type slideResp struct {
		SlideID    string `json:"slide_id"`
		HTML       string `json:"html"`
		DurationMs int    `json:"duration_ms"`
		Narration  string `json:"narration"`
	}

	var slides []slideResp
	for rows.Next() {
		var s slideResp
		if err := rows.Scan(&s.SlideID, &s.HTML, &s.DurationMs, &s.Narration); err == nil {
			slides = append(slides, s)
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"id":     lessonID,
		"title":  title,
		"slides": slides,
	})
}

func (s *Service) handleGetTest(w http.ResponseWriter, r *http.Request, owner, lessonID string) {
	ctx := r.Context()
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, owner+":"+lessonID); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	var courseID string
	// A Lesson that arrived with a published copy stays closed until its predecessor is passed.
	if err = tx.QueryRow(ctx, `SELECT cu.course_id::text FROM course_lesson_stubs cls JOIN course_units cu ON cu.id=cls.unit_id WHERE cls.id=$1::uuid AND cls.learner_id=$2::uuid AND cls.status<>'locked'`, lessonID, owner).Scan(&courseID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, `{"error":"lesson not found"}`, 404)
			return
		}
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	var totalTopics int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM lesson_questions WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid`, lessonID, owner).Scan(&totalTopics); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	ttl := s.opts.SessionTTL
	if ttl <= 0 {
		ttl = 7 * 24 * time.Hour
	}
	var sessionID, state string
	var queueRaw, resolvedRaw []byte
	var createdAt, updatedAt time.Time
	err = tx.QueryRow(ctx, `SELECT id::text, state, question_queue, resolved_topics, created_at, updated_at FROM lesson_test_sessions WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid ORDER BY (state='passed') DESC, created_at DESC, id DESC LIMIT 1`, lessonID, owner).Scan(&sessionID, &state, &queueRaw, &resolvedRaw, &createdAt, &updatedAt)
	var queue []queuedQuestion
	var resolved []string
	fresh := errors.Is(err, pgx.ErrNoRows)
	if err != nil && !fresh {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	if !fresh {
		if json.Unmarshal(queueRaw, &queue) != nil || json.Unmarshal(resolvedRaw, &resolved) != nil {
			http.Error(w, `{"error":"invalid session state"}`, 500)
			return
		}
		fresh = state == "abandoned" || (state == "in_progress" && (time.Since(createdAt) > ttl || time.Since(updatedAt) > ttl))
		if fresh && state == "in_progress" {
			if _, err = tx.Exec(ctx, `UPDATE lesson_test_sessions SET state='abandoned', updated_at=now() WHERE id=$1::uuid`, sessionID); err != nil {
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
		}
	}
	if fresh {
		queue = nil
		resolved = nil
		rows, qErr := tx.Query(ctx, `SELECT id::text, topic_id, prompt, choices FROM lesson_questions WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid ORDER BY position`, lessonID, owner)
		if qErr != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		for rows.Next() {
			var q queuedQuestion
			var raw []byte
			if err = rows.Scan(&q.SourceID, &q.TopicID, &q.Prompt, &raw); err != nil {
				rows.Close()
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
			if err = json.Unmarshal(raw, &q.Choices); err != nil {
				rows.Close()
				http.Error(w, `{"error":"invalid question"}`, 500)
				return
			}
			q.QuestionID = uuid.NewString()
			q.OriginalID = q.SourceID
			queue = append(queue, q)
		}
		err = rows.Err()
		rows.Close()
		if err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		if len(queue) == 0 {
			http.Error(w, `{"error":"no test questions found for lesson"}`, 404)
			return
		}
		if sessionID != "" && len(queue) > 1 {
			queue = append(queue[1:], queue[0])
		}
		var reviews []reviewQuestion
		var rErr error
		if !s.opts.ReviewQuestionsDisabled {
			reviews, rErr = selectReviewQuestions(ctx, tx, owner, lessonID, courseID)
		}
		if rErr != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		queue = append(reviewQueue(reviews), queue...)
		raw, _ := json.Marshal(queue)
		if err = tx.QueryRow(ctx, `INSERT INTO lesson_test_sessions (lesson_stub_id, learner_id, question_queue, resolved_topics) VALUES ($1::uuid,$2::uuid,$3,'[]') RETURNING id::text`, lessonID, owner, raw).Scan(&sessionID); err != nil {
			http.Error(w, `{"error":"failed to create test session"}`, 500)
			return
		}
		if err = saveReviewSnapshots(ctx, tx, sessionID, owner, lessonID, reviews); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		state = "in_progress"
	}
	if err = tx.Commit(ctx); err != nil {
		http.Error(w, `{"error":"commit failed"}`, 500)
		return
	}
	if fresh && s.opts.Events != nil {
		_ = s.opts.Events.Capture(owner, "lesson_test_started", map[string]any{"source": "api", "platform": "web", "app_version": testAppVersion(r), "course_id": courseID, "lesson_id": lessonID, "question_count": totalTopics})
	}
	minGap, maxTopic, maxTest := s.opts.MinGap, s.opts.MaxVariantsPerTopic, s.opts.MaxVariantsPerTest
	if minGap <= 0 {
		minGap = 2
	}
	if maxTopic <= 0 {
		maxTopic = 3
	}
	if maxTest <= 0 {
		maxTest = 12
	}
	writeJSON(w, http.StatusOK, map[string]any{"session_id": sessionID, "lesson_id": lessonID, "course_id": courseID, "questions": publicQueue(queue), "resolved_topics": len(resolved), "total_topics": totalTopics, "min_gap": minGap, "max_variants_per_topic": maxTopic, "max_variants_per_test": maxTest, "passed": state == "passed"})
}

func (s *Service) handleAnswerTest(w http.ResponseWriter, r *http.Request, owner, lessonID string) {
	var body struct {
		QuestionID   string `json:"question_id"`
		ChoiceIndex  int    `json:"choice_index"`
		Confidence   string `json:"confidence,omitempty"`
		OperationKey string `json:"operation_key,omitempty"`
		ActionKey    string `json:"action_key,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, `{"error":"invalid answer body"}`, http.StatusBadRequest)
		return
	}
	confidence, confErr := ParseConfidence(body.Confidence)
	if confErr != nil {
		http.Error(w, `{"error":"invalid confidence"}`, http.StatusBadRequest)
		return
	}

	ctx := r.Context()
	type pendingEvent struct {
		name  string
		props map[string]any
	}
	var pending []pendingEvent
	committed := false
	emit := func(name string, props map[string]any) { pending = append(pending, pendingEvent{name, props}) }
	defer func() {
		if committed && s.opts.Events != nil {
			for _, event := range pending {
				_ = s.opts.Events.Capture(owner, event.name, event.props)
			}
		}
	}()

	opKey := body.OperationKey
	if opKey == "" {
		opKey = body.ActionKey
	}
	if opKey != "" {
		if err := ValidateOperationKey(opKey); err != nil {
			http.Error(w, `{"error":"invalid operation key"}`, http.StatusBadRequest)
			return
		}

	}

	minGap := s.opts.MinGap
	if minGap <= 0 {
		minGap = 2
	}
	maxTopicVariants := s.opts.MaxVariantsPerTopic
	if maxTopicVariants <= 0 {
		maxTopicVariants = 3
	}
	maxTestVariants := s.opts.MaxVariantsPerTest
	if maxTestVariants <= 0 {
		maxTestVariants = 12
	}

	sessionTTL := s.opts.SessionTTL
	if sessionTTL <= 0 {
		sessionTTL = 7 * 24 * time.Hour
	}

	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		http.Error(w, `{"error":"transaction error"}`, http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if opKey != "" {
		if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 1))`, opKey); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
	}
	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, owner+":"+lessonID); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	// Find active session with FOR UPDATE to serialize concurrent submissions
	var sessionID, sessionState string
	var queueRaw, resolvedRaw []byte
	var firstTryCorrect, variantsServed int
	var createdAt, updatedAt time.Time
	err = tx.QueryRow(ctx, `
		SELECT id::text, state, question_queue, resolved_topics, first_try_correct, variants_served, created_at, updated_at
		FROM lesson_test_sessions
		WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid
		ORDER BY (state='passed') DESC, created_at DESC, id DESC LIMIT 1
		FOR UPDATE`, lessonID, owner).Scan(&sessionID, &sessionState, &queueRaw, &resolvedRaw, &firstTryCorrect, &variantsServed, &createdAt, &updatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"unserved question key rejected"}`, http.StatusBadRequest)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	if opKey != "" {
		var opOwner, opSession, opLesson, opQuestion string
		var opChoice int
		var payload []byte
		err = tx.QueryRow(ctx, `SELECT learner_id::text, session_id::text, lesson_id::text, question_id, choice_index, response_payload FROM lesson_test_answer_operations WHERE operation_key=$1`, opKey).Scan(&opOwner, &opSession, &opLesson, &opQuestion, &opChoice, &payload)
		if err == nil {
			if opOwner != owner || opSession != sessionID || opLesson != lessonID || opQuestion != body.QuestionID || opChoice != body.ChoiceIndex {
				http.Error(w, `{"error":"operation key does not match answer"}`, 400)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(200)
			_, _ = w.Write(payload)
			return
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
	}

	if sessionState == "in_progress" && (time.Since(updatedAt) > sessionTTL || time.Since(createdAt) > sessionTTL) {
		if _, err = tx.Exec(ctx, `UPDATE lesson_test_sessions SET state='abandoned', updated_at=now() WHERE id=$1::uuid`, sessionID); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		if err = tx.Commit(ctx); err != nil {
			http.Error(w, `{"error":"commit failed"}`, 500)
			return
		}
		http.Error(w, `{"error":"session expired and abandoned"}`, http.StatusGone)
		return
	}
	if sessionState == "abandoned" {
		http.Error(w, `{"error":"session has been abandoned"}`, http.StatusGone)
		return
	}

	var totalTopics int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM lesson_questions WHERE lesson_stub_id=$1::uuid`, lessonID).Scan(&totalTopics); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	if totalTopics == 0 {
		http.Error(w, `{"error":"no test questions"}`, 400)
		return
	}
	var courseID string
	if err = tx.QueryRow(ctx, `SELECT cu.course_id::text FROM course_lesson_stubs cls JOIN course_units cu ON cu.id = cls.unit_id WHERE cls.id=$1::uuid`, lessonID).Scan(&courseID); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	if sessionState == "passed" {
		http.Error(w, `{"error":"unserved question key rejected"}`, 400)
		return
	}

	var currentQueue []queuedQuestion
	var resolvedTopics []string
	if json.Unmarshal(queueRaw, &currentQueue) != nil || json.Unmarshal(resolvedRaw, &resolvedTopics) != nil {
		http.Error(w, `{"error":"invalid session state"}`, 500)
		return
	}
	foundIdx := -1
	for i, q := range currentQueue {
		if q.QuestionID == body.QuestionID {
			foundIdx = i
			break
		}
	}

	if foundIdx == -1 {
		http.Error(w, `{"error":"unserved question key rejected"}`, http.StatusBadRequest)
		return
	}

	remainingQueue := make([]queuedQuestion, 0, len(currentQueue)-1)
	remainingQueue = append(remainingQueue, currentQueue[:foundIdx]...)
	remainingQueue = append(remainingQueue, currentQueue[foundIdx+1:]...)

	served := currentQueue[foundIdx]
	qID, topicID, isVariant := served.QuestionID, served.TopicID, served.IsVariant
	var prompt, explanation string
	var choicesRaw []byte
	var answerIndex int
	isReview := served.Kind == reviewKind
	if isVariant || isReview {
		err = tx.QueryRow(ctx, `SELECT prompt, choices, answer_index, explanation FROM lesson_test_variant_snapshots WHERE session_id=$1::uuid AND question_id=$2 AND lesson_stub_id=$3::uuid AND learner_id=$4::uuid`, sessionID, qID, lessonID, owner).Scan(&prompt, &choicesRaw, &answerIndex, &explanation)
	} else {
		err = tx.QueryRow(ctx, `SELECT prompt, choices, answer_index, explanation FROM lesson_questions WHERE id=$1::uuid AND lesson_stub_id=$2::uuid AND learner_id=$3::uuid`, served.SourceID, lessonID, owner).Scan(&prompt, &choicesRaw, &answerIndex, &explanation)
	}
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"unserved question key rejected"}`, 400)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	var choices []string
	if json.Unmarshal(choicesRaw, &choices) != nil {
		http.Error(w, `{"error":"invalid question"}`, 500)
		return
	}
	if body.ChoiceIndex < 0 || body.ChoiceIndex >= len(choices) {
		http.Error(w, `{"error":"choice index out of range"}`, 400)
		return
	}
	correct := body.ChoiceIndex == answerIndex

	if isReview {
		s.answerReview(w, r, tx, reviewAnswer{
			owner: owner, lessonID: lessonID, sessionID: sessionID, opKey: opKey, body: body.ChoiceIndex,
			served: served, remaining: remainingQueue, correct: correct, answerIndex: answerIndex, explanation: explanation,
			resolved: len(resolvedTopics), total: totalTopics,
		}, emit, &committed)
		return
	}

	// Record answer
	if _, err = tx.Exec(ctx, `
		INSERT INTO lesson_test_answers (session_id, learner_id, question_id, topic_id, selected_index, correct, is_variant, confidence)
		VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8)`,
		sessionID, owner, qID, topicID, body.ChoiceIndex, correct, isVariant, confidence); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	if confidence != "none" && s.opts.Events != nil {
		qKind := "test"
		if isVariant {
			qKind = "retry"
		}
		emit("confidence_tapped", map[string]any{
			"source":        "api",
			"platform":      "web",
			"app_version":   testAppVersion(r),
			"question_kind": qKind,
			"level":         confidence,
			"correct":       correct,
		})
	}

	var attemptForTopic int
	if err = tx.QueryRow(ctx, `SELECT count(*) FROM lesson_test_answers WHERE session_id=$1::uuid AND topic_id=$2 AND kind='test'`, sessionID, topicID).Scan(&attemptForTopic); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	if s.opts.Events != nil {
		emit("lesson_test_submitted", map[string]any{
			"source":      "api",
			"platform":    "web",
			"app_version": testAppVersion(r),
			"course_id":   courseID,
			"lesson_id":   lessonID,
			"topic_id":    topicID,
			"correct":     correct,
			"is_variant":  isVariant,
			"attempt":     attemptForTopic,
			"duration_ms": time.Since(createdAt).Milliseconds(),
			"score":       100 * firstTryCorrect / totalTopics,
		})
	}

	type slideResp struct {
		SlideID    string   `json:"slide_id"`
		HTML       string   `json:"html"`
		DurationMs int      `json:"duration_ms"`
		Narration  string   `json:"narration"`
		TopicIDs   []string `json:"topic_ids"`
	}

	if !correct {
		if s.opts.Events != nil {
			emit("lesson_test_answer_wrong", map[string]any{
				"source":            "api",
				"platform":          "web",
				"app_version":       testAppVersion(r),
				"course_id":         courseID,
				"lesson_id":         lessonID,
				"topic_id":          topicID,
				"is_variant":        isVariant,
				"attempt_for_topic": attemptForTopic,
			})
			emit("retry_variant_queued", map[string]any{
				"source":      "api",
				"platform":    "web",
				"app_version": testAppVersion(r),
				"course_id":   courseID,
				"lesson_id":   lessonID,
				"topic_id":    topicID,
			})
		}

		// Look up private pool for this topic
		var poolVariantsRaw []byte
		if err = tx.QueryRow(ctx, `SELECT variants FROM lesson_retry_pools WHERE lesson_stub_id=$1::uuid AND topic_id=$2`, lessonID, topicID).Scan(&poolVariantsRaw); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}

		type variantItem struct {
			QuestionID  string   `json:"question_id"`
			TopicID     string   `json:"topic_id"`
			VariantOf   string   `json:"variant_of"`
			Prompt      string   `json:"prompt"`
			Choices     []string `json:"choices"`
			AnswerIndex int      `json:"answer_index"`
			Explanation string   `json:"explanation"`
		}
		var poolVariants []variantItem
		if len(poolVariantsRaw) > 0 && json.Unmarshal(poolVariantsRaw, &poolVariants) != nil {
			http.Error(w, `{"error":"approved retry pool unavailable"}`, http.StatusServiceUnavailable)
			return
		}

		answeredRows, qErr := tx.Query(ctx, `SELECT instruction_snapshot->>'pool_question_id' FROM lesson_test_variant_snapshots WHERE session_id=$1::uuid`, sessionID)
		if qErr != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		usedVariantIDs := make(map[string]bool)
		for answeredRows.Next() {
			var uid *string
			if err = answeredRows.Scan(&uid); err != nil {
				answeredRows.Close()
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
			if uid != nil {
				usedVariantIDs[*uid] = true
			}
		}
		err = answeredRows.Err()
		answeredRows.Close()
		if err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}

		var selectedVariant *variantItem
		for i := range poolVariants {
			if !usedVariantIDs[poolVariants[i].QuestionID] {
				selectedVariant = &poolVariants[i]
				break
			}
		}

		variantSource := "pool"
		var variantReason string

		// Owner decision (ADR 0011, E4-06): when a retry pool is exhausted reuse the pool reordered for free; no paid on-demand variants
		if selectedVariant == nil {
			if len(poolVariants) > 0 {
				base := poolVariants[0]
				reordered, newIdx := ReorderChoices(base.Choices, base.AnswerIndex)
				selectedVariant = &variantItem{
					QuestionID:  fmt.Sprintf("%s-reordered-%d", base.QuestionID, attemptForTopic),
					TopicID:     topicID,
					VariantOf:   qID,
					Prompt:      base.Prompt,
					Choices:     reordered,
					AnswerIndex: newIdx,
					Explanation: base.Explanation,
				}
				variantSource = "pool_exhausted_fallback"
				variantReason = "pool_exhausted"
			} else {
				http.Error(w, `{"error":"approved retry pool unavailable"}`, http.StatusServiceUnavailable)
				return
			}

			if s.opts.Events != nil {
				emit("retry_variant_pool_exhausted", map[string]any{
					"source":      "api",
					"platform":    "web",
					"app_version": testAppVersion(r),
					"course_id":   courseID,
					"lesson_id":   lessonID,
					"topic_id":    topicID,
					"error_code":  variantReason,
				})
			}
		}

		if s.opts.Events != nil {
			emit("retry_variant_served", map[string]any{
				"source":         "api",
				"platform":       "web",
				"app_version":    testAppVersion(r),
				"course_id":      courseID,
				"lesson_id":      lessonID,
				"topic_id":       topicID,
				"variant_source": variantSource,
			})
		}

		poolQuestionID := selectedVariant.QuestionID
		selectedVariant.QuestionID = uuid.NewString()
		selectedVariant.VariantOf = served.VariantOf
		if selectedVariant.VariantOf == "" {
			selectedVariant.VariantOf = served.QuestionID
		}

		// Persist served variant snapshot & provenance with retained instruction snapshot
		choicesJSON, _ := json.Marshal(selectedVariant.Choices)
		var generationID string
		var pinnedInstructions []*enginev1.CourseInstruction
		pinErr := tx.QueryRow(ctx, `SELECT id::text FROM lesson_generations WHERE lesson_id=$1::uuid AND learner_id=$2::uuid AND state='completed' ORDER BY created_at DESC LIMIT 1`, lessonID, owner).Scan(&generationID)
		if pinErr == nil {
			pinnedInstructions, pinErr = steering.Snapshot(ctx, tx, owner, generationID)
		}
		if pinErr != nil && !errors.Is(pinErr, pgx.ErrNoRows) {
			http.Error(w, `{"error":"instruction snapshot unavailable"}`, 500)
			return
		}
		instrJSON, _ := json.Marshal(map[string]any{
			"instructions":     pinnedInstructions,
			"lesson_id":        lessonID,
			"course_id":        courseID,
			"topic_id":         topicID,
			"variant_of":       selectedVariant.VariantOf,
			"pool_question_id": poolQuestionID,
		})
		var reasonVal *string
		if variantReason != "" {
			reasonVal = &variantReason
		}
		if _, err = tx.Exec(ctx, `
			INSERT INTO lesson_test_variant_snapshots (
				session_id, learner_id, lesson_stub_id, topic_id, question_id, variant_of, source, reason, prompt, choices, answer_index, explanation, instruction_snapshot
			) VALUES (
				$1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
			) ON CONFLICT (session_id, question_id) DO UPDATE SET
				source = EXCLUDED.source,
				reason = EXCLUDED.reason,
				choices = EXCLUDED.choices,
				answer_index = EXCLUDED.answer_index`,
			sessionID, owner, lessonID, topicID, selectedVariant.QuestionID, selectedVariant.VariantOf, variantSource, reasonVal, selectedVariant.Prompt, choicesJSON, selectedVariant.AnswerIndex, selectedVariant.Explanation, instrJSON); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}

		publicVariant := PublicQuestion{
			QuestionID: selectedVariant.QuestionID,
			TopicID:    topicID,
			Prompt:     selectedVariant.Prompt,
			Choices:    selectedVariant.Choices,
			VariantOf:  selectedVariant.VariantOf,
			IsVariant:  true,
		}

		insertAt := minGap
		if insertAt > len(remainingQueue) {
			insertAt = len(remainingQueue)
		}
		updatedQueue := make([]queuedQuestion, 0, len(remainingQueue)+1)
		updatedQueue = append(updatedQueue, remainingQueue[:insertAt]...)
		updatedQueue = append(updatedQueue, queuedQuestion{PublicQuestion: publicVariant, SourceID: selectedVariant.QuestionID, OriginalID: served.OriginalID})
		updatedQueue = append(updatedQueue, remainingQueue[insertAt:]...)
		updatedQueueJSON, _ := json.Marshal(updatedQueue)

		newVariantsServed := variantsServed + 1
		if _, err = tx.Exec(ctx, `
			UPDATE lesson_test_sessions
			SET question_queue = $2, variants_served = variants_served + 1, updated_at = now()
			WHERE id=$1::uuid`, sessionID, updatedQueueJSON); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}

		// Check consecutive wrong variants for this topic
		var consecutiveWrongVariants int
		histRows, err := tx.Query(ctx, `
			SELECT is_variant, correct
			FROM lesson_test_answers
			WHERE session_id=$1::uuid AND topic_id=$2 AND kind='test'
			ORDER BY created_at DESC`, sessionID, topicID)
		if err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		{
			for histRows.Next() {
				var isV, isC bool
				if err := histRows.Scan(&isV, &isC); err != nil {
					histRows.Close()
					http.Error(w, `{"error":"database error"}`, 500)
					return
				}
				{
					if isC {
						break
					}
					if isV {
						consecutiveWrongVariants++
					} else {
						break
					}
				}
			}
			if err = histRows.Err(); err != nil {
				histRows.Close()
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
			histRows.Close()
		}

		offerRecap := (isVariant && consecutiveWrongVariants >= maxTopicVariants)
		var recapSlides []slideResp
		if offerRecap {
			sRows, err := tx.Query(ctx, `
				SELECT slide_id, html, duration_ms, narration, topic_ids
				FROM lesson_slides
				WHERE lesson_stub_id=$1::uuid AND $2 = ANY(topic_ids)
				ORDER BY position ASC`, lessonID, topicID)
			if err != nil {
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
			{
				for sRows.Next() {
					var sl slideResp
					if err := sRows.Scan(&sl.SlideID, &sl.HTML, &sl.DurationMs, &sl.Narration, &sl.TopicIDs); err != nil {
						sRows.Close()
						http.Error(w, `{"error":"database error"}`, 500)
						return
					}
					{
						recapSlides = append(recapSlides, sl)
					}
				}
				if err = sRows.Err(); err != nil {
					sRows.Close()
					http.Error(w, `{"error":"database error"}`, 500)
					return
				}
				sRows.Close()
			}
		}

		offerLeaveResume := (newVariantsServed >= maxTestVariants)

		retryQueueCount := 0
		for _, q := range updatedQueue {
			if q.IsVariant {
				retryQueueCount++
			}
		}

		resp := map[string]any{
			"correct":           false,
			"passed":            false,
			"answer_index":      answerIndex,
			"explanation":       explanation,
			"resolved_topics":   len(resolvedTopics),
			"total_topics":      totalTopics,
			"retry_queue_count": retryQueueCount,
			"retry_variant":     publicVariant,
		}
		if confidence == "sure" {
			zone := s.learnerTimeZone(ctx, tx, owner)
			scheduled, schedErr := upsertScheduleOnMissTx(ctx, tx, owner, courseID, lessonID, topicID, zone, s.now())
			if schedErr != nil {
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
			if scheduled {
				resp["due_next_day"] = true
			}
		}
		resp["reaction"] = characters.ReactionFor(false, false, true)
		if offerRecap {
			resp["offer_recap"] = true
			resp["recap_slides"] = recapSlides
		}
		if offerLeaveResume {
			resp["offer_leave_resume"] = true
		}

		if opKey != "" {
			payloadBytes, _ := json.Marshal(resp)
			if _, err = tx.Exec(ctx, `
				INSERT INTO lesson_test_answer_operations (operation_key, session_id, learner_id, lesson_id, question_id, choice_index, response_payload)
				VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7)`,
				opKey, sessionID, owner, lessonID, qID, body.ChoiceIndex, payloadBytes); err != nil {
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
		}

		if err := tx.Commit(ctx); err != nil {
			http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
			return
		}

		committed = true
		writeJSON(w, http.StatusOK, resp)
		return
	}

	// Correct answer
	if isVariant && s.opts.Events != nil {
		emit("retry_variant_answered", map[string]any{
			"source":      "api",
			"platform":    "web",
			"app_version": testAppVersion(r),
			"course_id":   courseID,
			"lesson_id":   lessonID,
			"topic_id":    topicID,
			"correct":     true,
		})
	}

	topicAlreadyResolved := false
	for _, t := range resolvedTopics {
		if t == served.OriginalID {
			topicAlreadyResolved = true
			break
		}
	}
	if !topicAlreadyResolved {
		resolvedTopics = append(resolvedTopics, served.OriginalID)
	}

	firstTryInc := 0
	if !isVariant {
		firstTryInc = 1
	}

	// Remove any remaining variants for this now-resolved topic from remainingQueue
	filteredQueue := make([]queuedQuestion, 0, len(remainingQueue))
	for _, q := range remainingQueue {
		if q.OriginalID != served.OriginalID {
			filteredQueue = append(filteredQueue, q)
		}
	}
	remainingQueue = filteredQueue

	allResolved := len(resolvedTopics) == totalTopics && totalTopics > 0
	if allResolved {
		remainingQueue = nil
	}
	queueEmpty := (len(remainingQueue) == 0)
	remainingQueueJSON, _ := json.Marshal(remainingQueue)
	newResolvedRaw, _ := json.Marshal(resolvedTopics)

	retryQueueCount := 0
	for _, q := range remainingQueue {
		if q.IsVariant {
			retryQueueCount++
		}
	}

	if !allResolved || !queueEmpty {
		if _, err = tx.Exec(ctx, `
			UPDATE lesson_test_sessions
			SET question_queue = $2, resolved_topics = $3, first_try_correct = first_try_correct + $4, updated_at = now()
			WHERE id=$1::uuid`, sessionID, remainingQueueJSON, newResolvedRaw, firstTryInc); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}

		resp := map[string]any{
			"correct":           true,
			"passed":            false,
			"answer_index":      answerIndex,
			"explanation":       explanation,
			"resolved_topics":   len(resolvedTopics),
			"total_topics":      totalTopics,
			"retry_queue_count": retryQueueCount,
			"reaction":          characters.ReactionFor(true, false, false),
		}

		if opKey != "" {
			payloadBytes, _ := json.Marshal(resp)
			if _, err = tx.Exec(ctx, `
				INSERT INTO lesson_test_answer_operations (operation_key, session_id, learner_id, lesson_id, question_id, choice_index, response_payload)
				VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7)`,
				opKey, sessionID, owner, lessonID, qID, body.ChoiceIndex, payloadBytes); err != nil {
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
		}

		if err := tx.Commit(ctx); err != nil {
			http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
			return
		}

		committed = true
		writeJSON(w, http.StatusOK, resp)
		return
	}

	// All topics resolved and queue empty -> PASS!
	if _, err = tx.Exec(ctx, `
		UPDATE lesson_test_sessions
		SET state = 'passed', question_queue = '[]'::jsonb, resolved_topics = $2, first_try_correct = first_try_correct + $3, updated_at = now()
		WHERE id=$1::uuid`, sessionID, newResolvedRaw, firstTryInc); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	// Mark current lesson stub as 'done'
	if _, err = tx.Exec(ctx, `UPDATE course_lesson_stubs SET status = 'done' WHERE id=$1::uuid`, lessonID); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	// A fork of a published copy (E16-05) and this unlock exclude each other, so the fork marker
	// is the first lesson that is really not yet unlocked.
	if err = steering.LockCopyTx(ctx, tx, lessonID); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	// Unlock next lesson stub in the course
	var nextLessonID string
	if err = tx.QueryRow(ctx, `
		SELECT cls.id::text FROM course_lesson_stubs cls
		WHERE cls.unit_id = (SELECT unit_id FROM course_lesson_stubs WHERE id=$1::uuid)
		  AND cls.position = (SELECT position + 1 FROM course_lesson_stubs WHERE id=$1::uuid)
	`, lessonID).Scan(&nextLessonID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	if nextLessonID == "" {
		if err = tx.QueryRow(ctx, `
			SELECT cls.id::text FROM course_lesson_stubs cls
			JOIN course_units cu ON cu.id = cls.unit_id
			WHERE cu.course_id = (SELECT cu2.course_id FROM course_lesson_stubs cs JOIN course_units cu2 ON cu2.id = cs.unit_id WHERE cs.id=$1::uuid)
			  AND cu.position = (SELECT cu3.position + 1 FROM course_lesson_stubs cs2 JOIN course_units cu3 ON cu3.id = cs2.unit_id WHERE cs2.id=$1::uuid)
			  AND cls.position = 0
		`, lessonID).Scan(&nextLessonID); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
	}

	// A Lesson already present in the learner's published copy opens at once (zero Credits);
	// any other Lesson waits to be generated. The pass above is still what unlocks either.
	reusedLesson, reusedVersion, nextStatus := "", 0, "ready_to_generate"
	if nextLessonID != "" {
		var reused bool
		var version *int
		var status string
		if err = tx.QueryRow(ctx, `
			WITH next AS (
				UPDATE course_lesson_stubs
				SET status = CASE WHEN EXISTS(SELECT 1 FROM generated_lessons g WHERE g.lesson_stub_id = course_lesson_stubs.id)
					THEN 'current' ELSE 'ready_to_generate' END
				WHERE id=$1::uuid AND status = 'locked'
				RETURNING id, status, reused_from_snapshot)
			SELECT n.status, n.status = 'current' AND n.reused_from_snapshot,
				(SELECT cc.version FROM course_copies cc JOIN course_units cu ON cu.course_id = cc.copy_course_id
				 JOIN course_lesson_stubs cs ON cs.unit_id = cu.id WHERE cs.id = n.id LIMIT 1)
			FROM next n`, nextLessonID).Scan(&status, &reused, &version); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		if status != "" {
			nextStatus = status
		}
		if reused && version != nil {
			reusedLesson, reusedVersion = nextLessonID, *version
		}
	}

	// Commit completion outbox atomically
	completion, err := tx.Exec(ctx, `
		INSERT INTO lesson_completion_outbox (learner_id, course_id, lesson_id, passed_at, state)
		VALUES ($1::uuid, $2::uuid, $3::uuid, $4, 'passed')
		ON CONFLICT (learner_id, lesson_id) DO NOTHING`,
		owner, courseID, lessonID, s.now())
	if err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	// Persist completed-lesson summary with weak topics
	ansRows, err := tx.Query(ctx, `
		SELECT topic_id, correct
		FROM lesson_test_answers
		WHERE session_id = $1::uuid AND kind='test'
		ORDER BY created_at ASC`, sessionID)
	var sessionAnswers []AnswerRecord
	if err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}
	{
		for ansRows.Next() {
			var rec AnswerRecord
			if err = ansRows.Scan(&rec.TopicID, &rec.Correct); err != nil {
				ansRows.Close()
				http.Error(w, `{"error":"database error"}`, 500)
				return
			}
			{
				sessionAnswers = append(sessionAnswers, rec)
			}
		}
		if err = ansRows.Err(); err != nil {
			ansRows.Close()
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
		ansRows.Close()
	}
	weakTopics := ExtractWeakTopics(sessionAnswers)

	var lessonTitle string
	if err = tx.QueryRow(ctx, `SELECT title FROM course_lesson_stubs WHERE id=$1::uuid`, lessonID).Scan(&lessonTitle); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	summaryText := FormatLessonSummary(lessonTitle, weakTopics, firstTryCorrect+firstTryInc, variantsServed)
	weakTopicsJSON, _ := json.Marshal(weakTopics)

	if _, err = tx.Exec(ctx, `
		INSERT INTO lesson_completion_summaries (learner_id, course_id, lesson_id, summary, weak_topics, first_try_perfect, duration_ms)
		VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)
		ON CONFLICT (learner_id, lesson_id) DO NOTHING`,
		owner, courseID, lessonID, summaryText, weakTopicsJSON, firstTryCorrect+firstTryInc == totalTopics && variantsServed == 0, time.Since(createdAt).Milliseconds()); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	zone := s.learnerTimeZone(ctx, tx, owner)
	if err = createSchedulesOnPassTx(ctx, tx, owner, courseID, lessonID, zone, s.now()); err != nil {
		http.Error(w, `{"error":"database error"}`, 500)
		return
	}

	resp := map[string]any{
		"correct":           true,
		"passed":            true,
		"answer_index":      answerIndex,
		"explanation":       explanation,
		"resolved_topics":   totalTopics,
		"total_topics":      totalTopics,
		"retry_queue_count": 0,
		"reaction":          characters.ReactionFor(true, true, false),
	}
	if nextLessonID != "" {
		resp["next_lesson_id"] = nextLessonID
		resp["next_lesson_status"] = nextStatus
	}

	if opKey != "" {
		payloadBytes, _ := json.Marshal(resp)
		if _, err = tx.Exec(ctx, `
			INSERT INTO lesson_test_answer_operations (operation_key, session_id, learner_id, lesson_id, question_id, choice_index, response_payload)
			VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7)`,
			opKey, sessionID, owner, lessonID, qID, body.ChoiceIndex, payloadBytes); err != nil {
			http.Error(w, `{"error":"database error"}`, 500)
			return
		}
	}

	if err = tx.Commit(ctx); err != nil {
		http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
		return
	}

	committed = true
	if err := gamification.NewWithClock(s.opts.Pool, s.opts.Events, s.now).Consume(ctx, owner); err != nil {
		// Completion is durable; the outbox sweep and progress Retry resume XP.
		slog.ErrorContext(ctx, "completion XP projection pending", "error", err)
		resp["xp_pending"] = true
	}
	if completion.RowsAffected() == 1 && s.opts.Events != nil {
		emit("lesson_test_passed", map[string]any{
			"source":            "api",
			"platform":          "web",
			"app_version":       testAppVersion(r),
			"course_id":         courseID,
			"lesson_id":         lessonID,
			"first_try_correct": firstTryCorrect + firstTryInc,
			"variants_served":   variantsServed,
			"duration_ms":       time.Since(createdAt).Milliseconds(),
			"score":             100 * (firstTryCorrect + firstTryInc) / totalTopics,
			"question_count":    totalTopics,
		})
	}

	if reusedLesson != "" && completion.RowsAffected() == 1 && s.opts.Events != nil {
		emit("published_lesson_reused", map[string]any{"source": "api", "platform": "web", "app_version": testAppVersion(r), "course_id": courseID, "lesson_id": reusedLesson, "version": reusedVersion})
	}

	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleRecap(w http.ResponseWriter, r *http.Request, owner, lessonID string) {
	ctx := r.Context()
	topicID := r.URL.Query().Get("topic_id")
	if topicID == "" {
		http.Error(w, `{"error":"topic_id required"}`, http.StatusBadRequest)
		return
	}

	rows, err := s.opts.Pool.Query(ctx, `
		SELECT slide_id, html, duration_ms, narration, topic_ids
		FROM lesson_slides
		WHERE lesson_stub_id=$1::uuid AND $2 = ANY(topic_ids) AND learner_id=$3::uuid
		ORDER BY position ASC`, lessonID, topicID, owner)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	type slideResp struct {
		SlideID    string   `json:"slide_id"`
		HTML       string   `json:"html"`
		DurationMs int      `json:"duration_ms"`
		Narration  string   `json:"narration"`
		TopicIDs   []string `json:"topic_ids"`
	}
	var slides []slideResp
	for rows.Next() {
		var sl slideResp
		if err := rows.Scan(&sl.SlideID, &sl.HTML, &sl.DurationMs, &sl.Narration, &sl.TopicIDs); err == nil {
			slides = append(slides, sl)
		}
	}

	if s.opts.Events != nil {
		var courseID string
		// Analytics property only: the recap already succeeded, so a failed lookup is logged, not surfaced.
		if err := s.opts.Pool.QueryRow(ctx, `SELECT cu.course_id::text FROM course_lesson_stubs cls JOIN course_units cu ON cu.id = cls.unit_id WHERE cls.id=$1::uuid`, lessonID).Scan(&courseID); err != nil {
			slog.WarnContext(ctx, "recap analytics course lookup failed", "error", err)
		}
		_ = s.opts.Events.Capture(owner, "lesson_test_recap_shown", map[string]any{
			"source":      "api",
			"platform":    "web",
			"app_version": "1.0.0",
			"course_id":   courseID,
			"lesson_id":   lessonID,
			"topic_id":    topicID,
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"topic_id": topicID,
		"slides":   slides,
	})
}

func pathClean(p string) string {
	return strings.TrimSuffix(strings.TrimSpace(p), "/")
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}
