package lessontest

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/datamonsterr/duolify/services/api/internal/accounts"
	"github.com/datamonsterr/duolify/services/api/internal/characters"
	"github.com/datamonsterr/duolify/services/api/internal/gamification"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	maxReviewQuestions = 10
	maxReviewPerTopic  = 2
	reviewStreakMin    = 5
	reviewRetireHits   = 3
)

var errInvalidConfidence = errors.New("confidence must be sure, think_so, guess, or none")

// ParseConfidence normalizes an optional confidence tap level.
func ParseConfidence(raw string) (string, error) {
	switch raw {
	case "", "none":
		return "none", nil
	case "sure", "think_so", "guess":
		return raw, nil
	default:
		return "", errInvalidConfidence
	}
}

// NextLocalDayMidnight returns 00:00:00 in the learner's timezone `days` local days after `now`.
func NextLocalDayMidnight(now time.Time, zone string, days int) time.Time {
	loc := time.UTC
	if zone != "" && zone != "Local" {
		if loaded, err := time.LoadLocation(zone); err == nil {
			loc = loaded
		}
	}
	local := now.In(loc)
	return time.Date(local.Year(), local.Month(), local.Day()+days, 0, 0, 0, 0, loc).UTC()
}

// InitialReviewSchedule returns the initial step, success count, and next-day due time on Lesson pass.
func InitialReviewSchedule(now time.Time, zone string) (step int, successes int, dueAt time.Time) {
	return 1, 0, NextLocalDayMidnight(now, zone, 1)
}

// NextReviewSchedule computes the updated (step, successes, dueAt, retired) for a topic in Review.
func NextReviewSchedule(now time.Time, zone string, currentStep int, successes int, correct bool) (int, int, time.Time, bool) {
	if !correct {
		return 1, 0, NextLocalDayMidnight(now, zone, 1), false
	}
	nextSuccesses := successes + 1
	nextStep := 3
	switch {
	case currentStep < 3:
		nextStep = 3
	case currentStep < 7:
		nextStep = 7
	default:
		nextStep = 21
	}
	retired := nextSuccesses >= reviewRetireHits
	return nextStep, nextSuccesses, NextLocalDayMidnight(now, zone, nextStep), retired
}

// StoredVariant holds one pre-generated question variant read from lesson_retry_pools.
type StoredVariant struct {
	PoolQuestionID string   `json:"pool_question_id"`
	CourseID       string   `json:"course_id"`
	CourseTitle    string   `json:"course_title"`
	LessonID       string   `json:"lesson_id"`
	LessonTitle    string   `json:"lesson_title"`
	TopicID        string   `json:"topic_id"`
	Prompt         string   `json:"prompt"`
	Choices        []string `json:"choices"`
	AnswerIndex    int      `json:"answer_index"`
	Explanation    string   `json:"explanation"`
}

// DueTopicVariants pairs a due schedule topic with its stored variants.
type DueTopicVariants struct {
	CourseID string
	LessonID string
	TopicID  string
	DueAt    time.Time
	Variants []StoredVariant
}

// SelectReviewQuestions picks up to maxTotal stored variants (at most maxPerTopic per topic,
// oldest due first) and interleaves them across Courses and Lessons.
func SelectReviewQuestions(due []DueTopicVariants, maxTotal int, maxPerTopic int) []StoredVariant {
	if maxTotal <= 0 || maxPerTopic <= 0 || len(due) == 0 {
		return nil
	}
	var round1, round2 []StoredVariant
	seenTopics := map[string]bool{}
	var filtered []DueTopicVariants
	for _, d := range due {
		key := d.CourseID + ":" + d.TopicID
		if seenTopics[key] || len(d.Variants) == 0 {
			continue
		}
		seenTopics[key] = true
		filtered = append(filtered, d)
	}
	for _, d := range filtered {
		if len(round1) >= maxTotal {
			break
		}
		round1 = append(round1, d.Variants[0])
	}
	if maxPerTopic >= 2 {
		for _, d := range filtered {
			if len(round1)+len(round2) >= maxTotal {
				break
			}
			if len(d.Variants) >= 2 {
				round2 = append(round2, d.Variants[1])
			}
		}
	}
	r1 := interleaveByCourseAndLesson(round1)
	r2 := interleaveByCourseAndLesson(round2)
	if len(r1) > 0 && len(r2) > 1 && r1[len(r1)-1].CourseID == r2[0].CourseID && r1[len(r1)-1].TopicID == r2[0].TopicID {
		r2 = append(r2[1:], r2[0])
	}
	out := make([]StoredVariant, 0, len(r1)+len(r2))
	out = append(out, r1...)
	out = append(out, r2...)
	return out
}

func interleaveByCourseAndLesson(items []StoredVariant) []StoredVariant {
	if len(items) <= 1 {
		return items
	}
	var courseOrder []string
	byCourse := map[string][]StoredVariant{}
	for _, item := range items {
		if _, ok := byCourse[item.CourseID]; !ok {
			courseOrder = append(courseOrder, item.CourseID)
		}
		byCourse[item.CourseID] = append(byCourse[item.CourseID], item)
	}
	for _, cid := range courseOrder {
		byCourse[cid] = interleaveByLesson(byCourse[cid])
	}
	out := make([]StoredVariant, 0, len(items))
	for len(out) < len(items) {
		for _, cid := range courseOrder {
			q := byCourse[cid]
			if len(q) == 0 {
				continue
			}
			out = append(out, q[0])
			byCourse[cid] = q[1:]
		}
	}
	return out
}

func interleaveByLesson(items []StoredVariant) []StoredVariant {
	if len(items) <= 1 {
		return items
	}
	var lessonOrder []string
	byLesson := map[string][]StoredVariant{}
	for _, item := range items {
		if _, ok := byLesson[item.LessonID]; !ok {
			lessonOrder = append(lessonOrder, item.LessonID)
		}
		byLesson[item.LessonID] = append(byLesson[item.LessonID], item)
	}
	out := make([]StoredVariant, 0, len(items))
	for len(out) < len(items) {
		for _, lid := range lessonOrder {
			q := byLesson[lid]
			if len(q) == 0 {
				continue
			}
			out = append(out, q[0])
			byLesson[lid] = q[1:]
		}
	}
	return out
}

type storedReviewQuestion struct {
	QuestionID     string   `json:"question_id"`
	PoolQuestionID string   `json:"pool_question_id,omitempty"`
	CourseID       string   `json:"course_id"`
	CourseTitle    string   `json:"course_title"`
	LessonID       string   `json:"lesson_id"`
	LessonTitle    string   `json:"lesson_title"`
	TopicID        string   `json:"topic_id"`
	Prompt         string   `json:"prompt"`
	Choices        []string `json:"choices"`
	AnswerIndex    int      `json:"answer_index"`
	Explanation    string   `json:"explanation"`
}

// PublicReviewQuestion is the client-facing review question without answer_index or explanation.
type PublicReviewQuestion struct {
	QuestionID  string   `json:"question_id"`
	CourseID    string   `json:"course_id"`
	CourseTitle string   `json:"course_title"`
	LessonID    string   `json:"lesson_id"`
	LessonTitle string   `json:"lesson_title"`
	TopicID     string   `json:"topic_id"`
	Prompt      string   `json:"prompt"`
	Choices     []string `json:"choices"`
}

func toPublicReviewQuestions(items []storedReviewQuestion, answered map[string]bool) []PublicReviewQuestion {
	out := make([]PublicReviewQuestion, 0, len(items))
	for _, q := range items {
		if answered[q.QuestionID] {
			continue
		}
		out = append(out, PublicReviewQuestion{
			QuestionID:  q.QuestionID,
			CourseID:    q.CourseID,
			CourseTitle: q.CourseTitle,
			LessonID:    q.LessonID,
			LessonTitle: q.LessonTitle,
			TopicID:     q.TopicID,
			Prompt:      q.Prompt,
			Choices:     q.Choices,
		})
	}
	return out
}

func (s *Service) learnerTimeZone(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, owner string) string {
	var zone string
	if err := q.QueryRow(ctx, `SELECT COALESCE(NULLIF(time_zone,''),'UTC') FROM learner_profiles WHERE learner_id=$1::uuid`, owner).Scan(&zone); err != nil {
		return "UTC"
	}
	if _, err := time.LoadLocation(zone); err != nil || zone == "Local" {
		return "UTC"
	}
	return zone
}

func createSchedulesOnPassTx(ctx context.Context, tx pgx.Tx, owner, courseID, lessonID, zone string, now time.Time) error {
	rows, err := tx.Query(ctx, `
		SELECT DISTINCT topic_id
		FROM lesson_questions
		WHERE lesson_stub_id=$1::uuid AND learner_id=$2::uuid AND trim(topic_id) <> ''`, lessonID, owner)
	if err != nil {
		return err
	}
	var topics []string
	for rows.Next() {
		var topic string
		if err = rows.Scan(&topic); err != nil {
			rows.Close()
			return err
		}
		topics = append(topics, topic)
	}
	err = rows.Err()
	rows.Close()
	if err != nil {
		return err
	}
	step, successes, dueAt := InitialReviewSchedule(now, zone)
	for _, topic := range topics {
		if _, err = tx.Exec(ctx, `
			INSERT INTO topic_schedules (learner_id, course_id, lesson_stub_id, topic_id, step, due_at, successes, retired_at, created_at, updated_at)
			VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7, NULL, $8, $8)
			ON CONFLICT (learner_id, course_id, topic_id) DO NOTHING`,
			owner, courseID, lessonID, topic, step, dueAt, successes, now); err != nil {
			return err
		}
	}
	return nil
}

// upsertScheduleOnMissTx puts the topic back at step 1, due the next local day, creating the
// schedule when none exists yet. It reports whether a schedule row exists afterwards.
func upsertScheduleOnMissTx(ctx context.Context, tx pgx.Tx, owner, courseID, lessonID, topicID, zone string, now time.Time) (bool, error) {
	if strings.TrimSpace(topicID) == "" {
		return false, nil
	}
	_, _, dueAt, _ := NextReviewSchedule(now, zone, 1, 0, false)
	tag, err := tx.Exec(ctx, `
		INSERT INTO topic_schedules (learner_id, course_id, lesson_stub_id, topic_id, step, due_at, successes, retired_at, created_at, updated_at)
		VALUES ($1::uuid, $2::uuid, NULLIF($3,'')::uuid, $4, 1, $5, 0, NULL, $6, $6)
		ON CONFLICT (learner_id, course_id, topic_id) DO UPDATE
		SET step=1, successes=0, retired_at=NULL, due_at=EXCLUDED.due_at, updated_at=EXCLUDED.updated_at`,
		owner, courseID, lessonID, topicID, dueAt, now)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() == 1, nil
}

// ServeReviewHTTP handles /v1/review and /v1/review/* endpoints.
func (s *Service) ServeReviewHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	owner := accounts.LearnerID(r.Context())
	if owner == "" {
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
		return
	}
	path := pathClean(r.URL.Path)
	if (path == "/v1/review" || path == "/v1/review/due") && r.Method == http.MethodGet {
		s.handleReviewDue(w, r, owner)
		return
	}
	if path == "/v1/review/sessions" && r.Method == http.MethodPost {
		s.handleStartReviewSession(w, r, owner)
		return
	}
	if strings.HasPrefix(path, "/v1/review/sessions/") && r.Method == http.MethodPost {
		rest := strings.TrimPrefix(path, "/v1/review/sessions/")
		parts := strings.Split(rest, "/")
		if len(parts) == 2 && uuid.Validate(parts[0]) == nil {
			switch parts[1] {
			case "answer":
				s.handleAnswerReview(w, r, owner, parts[0])
				return
			case "complete":
				s.handleCompleteReview(w, r, owner, parts[0])
				return
			}
		}
	}
	http.NotFound(w, r)
}

func (s *Service) loadDueTopicsWithVariants(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, owner string, now time.Time) ([]DueTopicVariants, error) {
	rows, err := q.Query(ctx, `
		SELECT ts.course_id::text, c.title, COALESCE(ts.lesson_stub_id::text, ''), ts.topic_id, ts.due_at
		FROM topic_schedules ts
		JOIN courses c ON c.id=ts.course_id AND c.learner_id=ts.learner_id
		WHERE ts.learner_id=$1::uuid AND ts.retired_at IS NULL AND ts.due_at<=$2
		ORDER BY ts.due_at ASC, ts.course_id ASC, ts.topic_id ASC`, owner, now)
	if err != nil {
		return nil, err
	}
	type schedRow struct {
		courseID, courseTitle, lessonID, topicID string
		dueAt                                    time.Time
	}
	var scheds []schedRow
	for rows.Next() {
		var sr schedRow
		if err = rows.Scan(&sr.courseID, &sr.courseTitle, &sr.lessonID, &sr.topicID, &sr.dueAt); err != nil {
			rows.Close()
			return nil, err
		}
		scheds = append(scheds, sr)
	}
	err = rows.Err()
	rows.Close()
	if err != nil || len(scheds) == 0 {
		return nil, err
	}

	usage, err := loadVariantUsage(ctx, q, owner)
	if err != nil {
		return nil, err
	}
	var out []DueTopicVariants
	for _, sr := range scheds {
		pRows, pErr := q.Query(ctx, `
			SELECT p.lesson_stub_id::text, l.title, p.variants
			FROM lesson_retry_pools p
			JOIN course_lesson_stubs l ON l.id=p.lesson_stub_id AND l.learner_id=p.learner_id
			JOIN course_units u ON u.id=l.unit_id AND u.learner_id=p.learner_id
			WHERE p.learner_id=$1::uuid AND u.course_id=$2::uuid AND p.topic_id=$3
			ORDER BY (p.lesson_stub_id=NULLIF($4,'')::uuid) DESC, p.created_at ASC`,
			owner, sr.courseID, sr.topicID, sr.lessonID)
		if pErr != nil {
			return nil, pErr
		}
		var variants []StoredVariant
		firstLessonID := sr.lessonID
		for pRows.Next() {
			var lid, lTitle string
			var raw []byte
			if err = pRows.Scan(&lid, &lTitle, &raw); err != nil {
				pRows.Close()
				return nil, err
			}
			var poolItems []struct {
				QuestionID  string   `json:"question_id"`
				Prompt      string   `json:"prompt"`
				Choices     []string `json:"choices"`
				AnswerIndex int      `json:"answer_index"`
				Explanation string   `json:"explanation"`
			}
			if json.Unmarshal(raw, &poolItems) != nil {
				continue
			}
			for _, item := range poolItems {
				if strings.TrimSpace(item.Prompt) == "" || len(item.Choices) < 2 || item.AnswerIndex < 0 || item.AnswerIndex >= len(item.Choices) {
					continue
				}
				if firstLessonID == "" {
					firstLessonID = lid
				}
				variants = append(variants, StoredVariant{
					PoolQuestionID: item.QuestionID,
					CourseID:       sr.courseID,
					CourseTitle:    sr.courseTitle,
					LessonID:       lid,
					LessonTitle:    lTitle,
					TopicID:        sr.topicID,
					Prompt:         item.Prompt,
					Choices:        item.Choices,
					AnswerIndex:    item.AnswerIndex,
					Explanation:    item.Explanation,
				})
			}
		}
		pErr = pRows.Err()
		pRows.Close()
		if pErr != nil {
			return nil, pErr
		}
		if len(variants) == 0 {
			continue
		}
		out = append(out, DueTopicVariants{
			CourseID: sr.courseID,
			LessonID: firstLessonID,
			TopicID:  sr.topicID,
			DueAt:    sr.dueAt,
			Variants: RotateVariants(variants, usage[sr.courseID+"\x00"+sr.topicID]),
		})
	}
	return out, nil
}

// loadVariantUsage returns past Review serves keyed by course+topic, then pool question id.
func loadVariantUsage(ctx context.Context, q interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, owner string) (map[string]map[string]VariantUsage, error) {
	rows, err := q.Query(ctx, `
		SELECT course_id::text, topic_id, pool_question_id, count(*), max(created_at)
		FROM review_answers
		WHERE learner_id=$1::uuid AND pool_question_id IS NOT NULL
		GROUP BY course_id, topic_id, pool_question_id`, owner)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]map[string]VariantUsage{}
	for rows.Next() {
		var courseID, topicID, poolID string
		var u VariantUsage
		if err = rows.Scan(&courseID, &topicID, &poolID, &u.Count, &u.LastAt); err != nil {
			return nil, err
		}
		key := courseID + "\x00" + topicID
		if out[key] == nil {
			out[key] = map[string]VariantUsage{}
		}
		out[key][poolID] = u
	}
	return out, rows.Err()
}

// completionLocalDate is the learner-local calendar day a session finished, which is the day its streak credits.
func completionLocalDate(now time.Time, zone string) string {
	if d, err := gamification.LocalDate(now, zone); err == nil {
		return d
	}
	return now.UTC().Format(time.DateOnly)
}

func (s *Service) handleReviewDue(w http.ResponseWriter, r *http.Request, owner string) {
	ctx := r.Context()
	var dueCount int
	if err := s.opts.Pool.QueryRow(ctx, `
		SELECT count(*)
		FROM topic_schedules ts
		JOIN courses c ON c.id=ts.course_id AND c.learner_id=ts.learner_id
		WHERE ts.learner_id=$1::uuid AND ts.retired_at IS NULL AND ts.due_at<=$2
		  AND EXISTS (
		    SELECT 1
		    FROM lesson_retry_pools p
		    JOIN course_lesson_stubs l ON l.id=p.lesson_stub_id AND l.learner_id=p.learner_id
		    JOIN course_units u ON u.id=l.unit_id AND u.learner_id=p.learner_id
		    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(p.variants)='array' THEN p.variants ELSE '[]'::jsonb END) v
		    WHERE p.learner_id=ts.learner_id AND u.course_id=ts.course_id AND p.topic_id=ts.topic_id
		      AND length(trim(COALESCE(v->>'prompt','')))>0
		      AND CASE WHEN jsonb_typeof(v->'choices')='array' AND jsonb_typeof(v->'answer_index')='number'
		               THEN jsonb_array_length(v->'choices')>=2
		                AND (v->>'answer_index') ~ '^[0-9]+$'
		                AND (v->>'answer_index')::int < jsonb_array_length(v->'choices')
		               ELSE false END
		  )`, owner, s.now()).Scan(&dueCount); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"due_count": dueCount})
}

func (s *Service) handleStartReviewSession(w http.ResponseWriter, r *http.Request, owner string) {
	ctx := r.Context()
	now := s.now()
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 446))`, owner); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	zone := s.learnerTimeZone(ctx, tx, owner)
	today, err := gamification.LocalDate(now, zone)
	if err != nil {
		today = now.UTC().Format(time.DateOnly)
		zone = "UTC"
	}

	var existingID, existingDate string
	var existingDueCount int
	var existingQuestionsRaw []byte
	err = tx.QueryRow(ctx, `
		SELECT id::text, COALESCE(local_date::text, ''), due_count, questions
		FROM review_sessions
		WHERE learner_id=$1::uuid AND state='in_progress'
		ORDER BY created_at DESC, id DESC LIMIT 1
		FOR UPDATE`, owner).Scan(&existingID, &existingDate, &existingDueCount, &existingQuestionsRaw)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	if err == nil {
		if existingDate == today {
			var stored []storedReviewQuestion
			if json.Unmarshal(existingQuestionsRaw, &stored) == nil && len(stored) > 0 {
				aRows, aErr := tx.Query(ctx, `SELECT question_id, correct FROM review_answers WHERE session_id=$1::uuid`, existingID)
				if aErr != nil {
					http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
					return
				}
				answeredMap := map[string]bool{}
				var answeredCount, correctCount int
				for aRows.Next() {
					var qid string
					var ok bool
					if err = aRows.Scan(&qid, &ok); err != nil {
						aRows.Close()
						http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
						return
					}
					answeredMap[qid] = true
					answeredCount++
					if ok {
						correctCount++
					}
				}
				aRows.Close()
				remaining := toPublicReviewQuestions(stored, answeredMap)
				if len(remaining) > 0 {
					if err = tx.Commit(ctx); err != nil {
						http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
						return
					}
					writeJSON(w, http.StatusOK, map[string]any{
						"session_id": existingID,
						"due_count":  existingDueCount,
						"total":      len(stored),
						"answered":   answeredCount,
						"correct":    correctCount,
						"completed":  false,
						"questions":  remaining,
					})
					return
				}
			}
		}
		if _, err = tx.Exec(ctx, `UPDATE review_sessions SET state='abandoned', updated_at=$2 WHERE id=$1::uuid`, existingID, now); err != nil {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
			return
		}
	}

	due, err := s.loadDueTopicsWithVariants(ctx, tx, owner, now)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	dueCount := len(due)
	picked := SelectReviewQuestions(due, maxReviewQuestions, maxReviewPerTopic)
	if len(picked) == 0 {
		if err = tx.Commit(ctx); err != nil {
			http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"session_id": nil,
			"due_count":  0,
			"total":      0,
			"answered":   0,
			"correct":    0,
			"completed":  false,
			"questions":  []PublicReviewQuestion{},
		})
		return
	}

	stored := make([]storedReviewQuestion, 0, len(picked))
	for _, p := range picked {
		stored = append(stored, storedReviewQuestion{
			QuestionID:     uuid.NewString(),
			PoolQuestionID: p.PoolQuestionID,
			CourseID:       p.CourseID,
			CourseTitle:    p.CourseTitle,
			LessonID:       p.LessonID,
			LessonTitle:    p.LessonTitle,
			TopicID:        p.TopicID,
			Prompt:         p.Prompt,
			Choices:        p.Choices,
			AnswerIndex:    p.AnswerIndex,
			Explanation:    p.Explanation,
		})
	}
	storedRaw, _ := json.Marshal(stored)
	var sessionID string
	if err = tx.QueryRow(ctx, `
		INSERT INTO review_sessions (learner_id, state, due_count, questions, local_date, time_zone, created_at, updated_at)
		VALUES ($1::uuid, 'in_progress', $2, $3, $4::date, $5, $6, $6)
		RETURNING id::text`,
		owner, dueCount, storedRaw, today, zone, now).Scan(&sessionID); err != nil {
		http.Error(w, `{"error":"failed to create review session"}`, http.StatusInternalServerError)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
		return
	}
	if s.opts.Events != nil {
		_ = s.opts.Events.Capture(owner, "review_started", map[string]any{
			"source":      "api",
			"platform":    "web",
			"app_version": testAppVersion(r),
			"due_count":   dueCount,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session_id": sessionID,
		"due_count":  dueCount,
		"total":      len(stored),
		"answered":   0,
		"correct":    0,
		"completed":  false,
		"questions":  toPublicReviewQuestions(stored, nil),
	})
}

func (s *Service) handleAnswerReview(w http.ResponseWriter, r *http.Request, owner, sessionID string) {
	var body struct {
		QuestionID   string `json:"question_id"`
		ChoiceIndex  int    `json:"choice_index"`
		Confidence   string `json:"confidence,omitempty"`
		OperationKey string `json:"operation_key,omitempty"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, `{"error":"invalid answer body"}`, http.StatusBadRequest)
		return
	}
	confidence, err := ParseConfidence(body.Confidence)
	if err != nil {
		http.Error(w, `{"error":"invalid confidence"}`, http.StatusBadRequest)
		return
	}
	if body.OperationKey != "" && ValidateOperationKey(body.OperationKey) != nil {
		http.Error(w, `{"error":"invalid operation key"}`, http.StatusBadRequest)
		return
	}

	ctx := r.Context()
	now := s.now()
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 446))`, owner); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	var state, zone string
	var dueCount int
	var questionsRaw []byte
	err = tx.QueryRow(ctx, `
		SELECT state, COALESCE(NULLIF(time_zone,''), 'UTC'), due_count, questions
		FROM review_sessions
		WHERE id=$1::uuid AND learner_id=$2::uuid
		FOR UPDATE`, sessionID, owner).Scan(&state, &zone, &dueCount, &questionsRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"review session not found"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	var stored []storedReviewQuestion
	if json.Unmarshal(questionsRaw, &stored) != nil {
		http.Error(w, `{"error":"invalid review session"}`, http.StatusInternalServerError)
		return
	}
	var target *storedReviewQuestion
	for i := range stored {
		if stored[i].QuestionID == body.QuestionID {
			target = &stored[i]
			break
		}
	}
	if target == nil {
		http.Error(w, `{"error":"unknown review question"}`, http.StatusBadRequest)
		return
	}
	if body.ChoiceIndex < 0 || body.ChoiceIndex >= len(target.Choices) {
		http.Error(w, `{"error":"choice index out of range"}`, http.StatusBadRequest)
		return
	}

	// Idempotent replay by question_id in the same session or operation_key
	var prevChoice int
	var prevCorrect bool
	err = tx.QueryRow(ctx, `SELECT selected_index, correct FROM review_answers WHERE session_id=$1::uuid AND question_id=$2`, sessionID, body.QuestionID).Scan(&prevChoice, &prevCorrect)
	if err == nil {
		if prevChoice != body.ChoiceIndex {
			http.Error(w, `{"error":"question already answered"}`, http.StatusConflict)
			return
		}
		var answeredCount, correctCount int
		_ = tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE correct) FROM review_answers WHERE session_id=$1::uuid`, sessionID).Scan(&answeredCount, &correctCount)
		var streakQ bool
		_ = tx.QueryRow(ctx, `SELECT streak_qualified FROM review_sessions WHERE id=$1::uuid`, sessionID).Scan(&streakQ)
		writeJSON(w, http.StatusOK, map[string]any{
			"correct":        prevCorrect,
			"answer_index":   target.AnswerIndex,
			"explanation":    target.Explanation,
			"answered":       answeredCount,
			"correct_count":  correctCount,
			"total":          len(stored),
			"completed":      state == "completed",
			"streak_counted": streakQ,
			"due_next_day":   !prevCorrect && confidence == "sure",
			"reaction":       characters.ReactionFor(prevCorrect, false, !prevCorrect),
		})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	if state != "in_progress" {
		http.Error(w, `{"error":"review session already finished"}`, http.StatusConflict)
		return
	}
	if body.OperationKey != "" {
		var usedBy string
		opErr := tx.QueryRow(ctx, `SELECT question_id FROM review_answers WHERE learner_id=$1::uuid AND operation_key=$2`, owner, body.OperationKey).Scan(&usedBy)
		if opErr == nil {
			http.Error(w, `{"error":"operation key already used for another answer"}`, http.StatusConflict)
			return
		}
		if !errors.Is(opErr, pgx.ErrNoRows) {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
			return
		}
	}

	correct := body.ChoiceIndex == target.AnswerIndex
	var opKeyVal *string
	if body.OperationKey != "" {
		opKeyVal = &body.OperationKey
	}
	if _, err = tx.Exec(ctx, `
		INSERT INTO review_answers (session_id, learner_id, course_id, lesson_stub_id, question_id, pool_question_id, topic_id, selected_index, correct, confidence, operation_key, created_at)
		VALUES ($1::uuid, $2::uuid, $3::uuid, NULLIF($4,'')::uuid, $5, NULLIF($6,''), $7, $8, $9, $10, $11, $12)`,
		sessionID, owner, target.CourseID, target.LessonID, target.QuestionID, target.PoolQuestionID, target.TopicID, body.ChoiceIndex, correct, confidence, opKeyVal, now); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	// Update topic_schedules according to D4:
	// - wrong resets to step 1 due +1 day, successes=0
	// - confident miss ("sure" + wrong) is due the next day
	// - first-try correct advances one step (1->3->7->21) once all questions for this topic in this session are answered cleanly, and retires after 3 separate sessions
	if !correct {
		if _, err = upsertScheduleOnMissTx(ctx, tx, owner, target.CourseID, "", target.TopicID, zone, now); err != nil {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
			return
		}
	} else {
		topicQuestions := 0
		for _, q := range stored {
			if q.CourseID == target.CourseID && q.TopicID == target.TopicID {
				topicQuestions++
			}
		}
		var topicAnswered int
		var allTopicCorrect bool
		if err = tx.QueryRow(ctx, `
			SELECT count(*), COALESCE(bool_and(correct), false)
			FROM review_answers
			WHERE session_id=$1::uuid AND course_id=$2::uuid AND topic_id=$3`,
			sessionID, target.CourseID, target.TopicID).Scan(&topicAnswered, &allTopicCorrect); err != nil {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
			return
		}
		if topicAnswered >= topicQuestions && allTopicCorrect {
			var curStep, curSuccesses int
			sErr := tx.QueryRow(ctx, `
				SELECT step, successes
				FROM topic_schedules
				WHERE learner_id=$1::uuid AND course_id=$2::uuid AND topic_id=$3
				FOR UPDATE`, owner, target.CourseID, target.TopicID).Scan(&curStep, &curSuccesses)
			if sErr == nil {
				nextStep, nextSucc, nextDue, retired := NextReviewSchedule(now, zone, curStep, curSuccesses, true)
				var retiredAt *time.Time
				if retired {
					retiredAt = &now
				}
				if _, err = tx.Exec(ctx, `
					UPDATE topic_schedules
					SET step=$4, successes=$5, due_at=$6, retired_at=$7, updated_at=$8
					WHERE learner_id=$1::uuid AND course_id=$2::uuid AND topic_id=$3`,
					owner, target.CourseID, target.TopicID, nextStep, nextSucc, nextDue, retiredAt, now); err != nil {
					http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
					return
				}
			} else if !errors.Is(sErr, pgx.ErrNoRows) {
				http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
				return
			}
		}
	}

	var answeredCount, correctCount int
	if err = tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE correct) FROM review_answers WHERE session_id=$1::uuid`, sessionID).Scan(&answeredCount, &correctCount); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	completed := answeredCount >= len(stored)
	streakQualified := false
	if completed {
		streakQualified = answeredCount >= reviewStreakMin || answeredCount >= len(stored)
		if _, err = tx.Exec(ctx, `
			UPDATE review_sessions
			SET state='completed', streak_qualified=$2, completed_at=$3, updated_at=$3, local_date=$4::date
			WHERE id=$1::uuid`, sessionID, streakQualified, now, completionLocalDate(now, zone)); err != nil {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
			return
		}
	} else {
		if _, err = tx.Exec(ctx, `UPDATE review_sessions SET updated_at=$2 WHERE id=$1::uuid`, sessionID, now); err != nil {
			http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
			return
		}
	}

	if err = tx.Commit(ctx); err != nil {
		http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
		return
	}

	if streakQualified {
		if sErr := gamification.NewWithClock(s.opts.Pool, s.opts.Events, s.now).RecordReviewStreak(ctx, owner); sErr != nil {
			slog.ErrorContext(ctx, "review streak update failed", "error", sErr)
		}
	}

	if s.opts.Events != nil {
		if confidence != "none" {
			_ = s.opts.Events.Capture(owner, "confidence_tapped", map[string]any{
				"source":        "api",
				"platform":      "web",
				"app_version":   testAppVersion(r),
				"question_kind": "review",
				"level":         confidence,
				"correct":       correct,
			})
		}
		if completed {
			_ = s.opts.Events.Capture(owner, "review_completed", map[string]any{
				"source":      "api",
				"platform":    "web",
				"app_version": testAppVersion(r),
				"due_count":   dueCount,
				"answered":    answeredCount,
				"correct":     correctCount,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"correct":        correct,
		"answer_index":   target.AnswerIndex,
		"explanation":    target.Explanation,
		"answered":       answeredCount,
		"correct_count":  correctCount,
		"total":          len(stored),
		"completed":      completed,
		"streak_counted": streakQualified,
		"due_next_day":   !correct && confidence == "sure",
		"reaction":       characters.ReactionFor(correct, completed, !correct),
	})
}

func (s *Service) handleCompleteReview(w http.ResponseWriter, r *http.Request, owner, sessionID string) {
	ctx := r.Context()
	now := s.now()
	tx, err := s.opts.Pool.Begin(ctx)
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err = tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 446))`, owner); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	var state, zone string
	var dueCount int
	var questionsRaw []byte
	var alreadyQualified bool
	err = tx.QueryRow(ctx, `
		SELECT state, COALESCE(NULLIF(time_zone,''), 'UTC'), due_count, questions, streak_qualified
		FROM review_sessions
		WHERE id=$1::uuid AND learner_id=$2::uuid
		FOR UPDATE`, sessionID, owner).Scan(&state, &zone, &dueCount, &questionsRaw, &alreadyQualified)
	if errors.Is(err, pgx.ErrNoRows) {
		http.Error(w, `{"error":"review session not found"}`, http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	var stored []storedReviewQuestion
	if json.Unmarshal(questionsRaw, &stored) != nil {
		http.Error(w, `{"error":"invalid review session"}`, http.StatusInternalServerError)
		return
	}

	var answeredCount, correctCount int
	if err = tx.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE correct) FROM review_answers WHERE session_id=$1::uuid`, sessionID).Scan(&answeredCount, &correctCount); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}

	if state == "completed" {
		if err = tx.Commit(ctx); err != nil {
			http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"session_id":     sessionID,
			"due_count":      dueCount,
			"answered":       answeredCount,
			"correct_count":  correctCount,
			"total":          len(stored),
			"completed":      true,
			"streak_counted": alreadyQualified,
		})
		return
	}

	if answeredCount < reviewStreakMin && answeredCount < len(stored) {
		http.Error(w, `{"error":"answer at least 5 questions or all due topics to complete review"}`, http.StatusConflict)
		return
	}

	streakQualified := answeredCount >= reviewStreakMin || answeredCount >= len(stored)
	if _, err = tx.Exec(ctx, `
		UPDATE review_sessions
		SET state='completed', streak_qualified=$2, completed_at=$3, updated_at=$3, local_date=$4::date
		WHERE id=$1::uuid`, sessionID, streakQualified, now, completionLocalDate(now, zone)); err != nil {
		http.Error(w, `{"error":"database error"}`, http.StatusInternalServerError)
		return
	}
	if err = tx.Commit(ctx); err != nil {
		http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
		return
	}

	if streakQualified {
		if sErr := gamification.NewWithClock(s.opts.Pool, s.opts.Events, s.now).RecordReviewStreak(ctx, owner); sErr != nil {
			slog.ErrorContext(ctx, "review streak update failed", "error", sErr)
		}
	}
	if s.opts.Events != nil {
		_ = s.opts.Events.Capture(owner, "review_completed", map[string]any{
			"source":      "api",
			"platform":    "web",
			"app_version": testAppVersion(r),
			"due_count":   dueCount,
			"answered":    answeredCount,
			"correct":     correctCount,
		})
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"session_id":     sessionID,
		"due_count":      dueCount,
		"answered":       answeredCount,
		"correct_count":  correctCount,
		"total":          len(stored),
		"completed":      true,
		"streak_counted": streakQualified,
	})
}

// VariantUsage records how often and when a pool variant was served in Review.
type VariantUsage struct {
	Count  int
	LastAt time.Time
}

// RotateVariants orders variants least-recently-used first (fewest past serves, then oldest
// last serve), keeping stored order on ties, so consecutive Reviews do not repeat questions.
func RotateVariants(variants []StoredVariant, usage map[string]VariantUsage) []StoredVariant {
	out := append([]StoredVariant(nil), variants...)
	sort.SliceStable(out, func(i, j int) bool {
		a, b := usage[out[i].PoolQuestionID], usage[out[j].PoolQuestionID]
		if a.Count != b.Count {
			return a.Count < b.Count
		}
		return a.LastAt.Before(b.LastAt)
	})
	return out
}
