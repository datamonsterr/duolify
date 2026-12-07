package lessontest

import (
	"context"
	"encoding/json"
	"net/http"
	"sort"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

const (
	reviewKind        = "review"
	maxReviewQuestion = 2
)

// reviewQuestion is a stored variant of an earlier Lesson, copied into the session so its answer key stays server-side.
type reviewQuestion struct {
	QuestionID     string
	SourceLessonID string
	TopicID        string
	Prompt         string
	Choices        []string
	AnswerIndex    int
	Explanation    string
}

type reviewCandidate struct {
	lessonID, topicID string
	variants          []reviewQuestion
	wrong, shown      int
	passedAt          time.Time
}

// RankReviewCandidates orders topics weakest first: most wrong answers, then oldest pass, then a stable id order.
func rankReviewCandidates(c []reviewCandidate) {
	sort.SliceStable(c, func(i, j int) bool {
		if c[i].wrong != c[j].wrong {
			return c[i].wrong > c[j].wrong
		}
		if !c[i].passedAt.Equal(c[j].passedAt) {
			return c[i].passedAt.Before(c[j].passedAt)
		}
		if c[i].lessonID != c[j].lessonID {
			return c[i].lessonID < c[j].lessonID
		}
		return c[i].topicID < c[j].topicID
	})
}

// selectReviewQuestions picks up to two stored variants from earlier passed Lessons of the Course. When the
// Lesson plan lists review targets only those Lessons qualify. No generation call, no Credits.
func selectReviewQuestions(ctx context.Context, tx pgx.Tx, owner, lessonID, courseID string) ([]reviewQuestion, error) {
	var planRaw []byte
	if err := tx.QueryRow(ctx, `SELECT plan FROM course_lesson_stubs WHERE id=$1::uuid`, lessonID).Scan(&planRaw); err != nil {
		return nil, err
	}
	targets := []string{}
	if len(planRaw) > 0 {
		var plan struct {
			ReviewLessonIDs []string `json:"review_lesson_ids"`
		}
		if json.Unmarshal(planRaw, &plan) == nil && len(plan.ReviewLessonIDs) > 0 {
			targets = plan.ReviewLessonIDs
		}
	}
	rows, err := tx.Query(ctx, `
		SELECT cls.id::text, p.topic_id, p.variants, o.passed_at,
		  (SELECT count(*) FROM lesson_test_answers a JOIN lesson_test_sessions s ON s.id=a.session_id
		    WHERE a.learner_id=$1::uuid AND NOT a.correct AND a.topic_id=p.topic_id
		      AND ((a.kind='test' AND s.lesson_stub_id=cls.id) OR (a.kind='review' AND a.source_lesson_id=cls.id))),
		  (SELECT count(*) FROM lesson_test_answers a
		    WHERE a.learner_id=$1::uuid AND a.kind='review' AND a.source_lesson_id=cls.id AND a.topic_id=p.topic_id)
		FROM course_lesson_stubs cls
		JOIN course_units cu ON cu.id=cls.unit_id
		JOIN lesson_completion_outbox o ON o.lesson_id=cls.id AND o.learner_id=$1::uuid
		JOIN lesson_retry_pools p ON p.lesson_stub_id=cls.id AND p.learner_id=$1::uuid
		WHERE cls.learner_id=$1::uuid AND cu.course_id=$2::uuid AND cls.id<>$3::uuid
		  AND cls.archived_at IS NULL AND cu.archived_at IS NULL
		  AND (cu.position, cls.position) < (SELECT cu2.position, cls2.position FROM course_lesson_stubs cls2 JOIN course_units cu2 ON cu2.id=cls2.unit_id WHERE cls2.id=$3::uuid)
		  AND (cardinality($4::text[])=0 OR cls.authored_id = ANY($4::text[]))`, owner, courseID, lessonID, targets)
	if err != nil {
		return nil, err
	}
	var cands []reviewCandidate
	for rows.Next() {
		var c reviewCandidate
		var raw []byte
		if err = rows.Scan(&c.lessonID, &c.topicID, &raw, &c.passedAt, &c.wrong, &c.shown); err != nil {
			rows.Close()
			return nil, err
		}
		var items []struct {
			QuestionID  string   `json:"question_id"`
			Prompt      string   `json:"prompt"`
			Choices     []string `json:"choices"`
			AnswerIndex int      `json:"answer_index"`
			Explanation string   `json:"explanation"`
		}
		if json.Unmarshal(raw, &items) != nil {
			continue
		}
		for _, it := range items {
			if it.Prompt == "" || it.Explanation == "" || it.AnswerIndex < 0 || it.AnswerIndex >= len(it.Choices) {
				continue
			}
			c.variants = append(c.variants, reviewQuestion{QuestionID: it.QuestionID, SourceLessonID: c.lessonID, TopicID: c.topicID, Prompt: it.Prompt, Choices: it.Choices, AnswerIndex: it.AnswerIndex, Explanation: it.Explanation})
		}
		if len(c.variants) > 0 {
			cands = append(cands, c)
		}
	}
	rows.Close()
	if err = rows.Err(); err != nil {
		return nil, err
	}
	rankReviewCandidates(cands)
	var out []reviewQuestion
	for _, c := range cands {
		if len(out) == maxReviewQuestion {
			break
		}
		q := c.variants[c.shown%len(c.variants)] // rotate through the stored variants over time
		q.QuestionID = uuid.NewString()
		out = append(out, q)
	}
	return out, nil
}

func reviewQueue(reviews []reviewQuestion) []queuedQuestion {
	out := make([]queuedQuestion, 0, len(reviews))
	for _, r := range reviews {
		out = append(out, queuedQuestion{
			PublicQuestion: PublicQuestion{QuestionID: r.QuestionID, TopicID: r.TopicID, Prompt: r.Prompt, Choices: r.Choices, Kind: reviewKind},
			SourceID:       r.QuestionID, OriginalID: r.QuestionID, SourceLessonID: r.SourceLessonID,
		})
	}
	return out
}

func saveReviewSnapshots(ctx context.Context, tx pgx.Tx, sessionID, owner, lessonID string, reviews []reviewQuestion) error {
	for _, r := range reviews {
		choices, _ := json.Marshal(r.Choices)
		prov, _ := json.Marshal(map[string]any{"source_lesson_id": r.SourceLessonID})
		if _, err := tx.Exec(ctx, `
			INSERT INTO lesson_test_variant_snapshots (session_id, learner_id, lesson_stub_id, topic_id, question_id, variant_of, source, prompt, choices, answer_index, explanation, instruction_snapshot)
			VALUES ($1::uuid,$2::uuid,$3::uuid,$4,$5,$6,'review',$7,$8,$9,$10,$11)`,
			sessionID, owner, lessonID, r.TopicID, r.QuestionID, r.SourceLessonID, r.Prompt, choices, r.AnswerIndex, r.Explanation, prov); err != nil {
			return err
		}
	}
	return nil
}

type reviewAnswer struct {
	owner, lessonID, sessionID, opKey string
	body                              int
	served                            queuedQuestion
	remaining                         []queuedQuestion
	correct                           bool
	answerIndex                       int
	explanation                       string
	resolved, total                   int
}

// answerReview records a review answer as a weak signal for its topic. It never changes the pass state,
// resolved topics, retry variants or recaps.
func (s *Service) answerReview(w http.ResponseWriter, r *http.Request, tx pgx.Tx, a reviewAnswer, emit func(string, map[string]any), committed *bool) {
	ctx := r.Context()
	fail := func() { http.Error(w, `{"error":"database error"}`, 500) }
	if _, err := tx.Exec(ctx, `
		INSERT INTO lesson_test_answers (session_id, learner_id, question_id, topic_id, selected_index, correct, kind, source_lesson_id)
		VALUES ($1::uuid,$2::uuid,$3,$4,$5,$6,'review',$7::uuid)`,
		a.sessionID, a.owner, a.served.QuestionID, a.served.TopicID, a.body, a.correct, a.served.SourceLessonID); err != nil {
		fail()
		return
	}
	queueJSON, _ := json.Marshal(a.remaining)
	if _, err := tx.Exec(ctx, `UPDATE lesson_test_sessions SET question_queue=$2, updated_at=now() WHERE id=$1::uuid`, a.sessionID, queueJSON); err != nil {
		fail()
		return
	}
	retry := 0
	for _, q := range a.remaining {
		if q.IsVariant {
			retry++
		}
	}
	resp := map[string]any{
		"correct": a.correct, "passed": false, "kind": reviewKind, "answer_index": a.answerIndex, "explanation": a.explanation,
		"resolved_topics": a.resolved, "total_topics": a.total, "retry_queue_count": retry,
	}
	if a.opKey != "" {
		payload, _ := json.Marshal(resp)
		if _, err := tx.Exec(ctx, `
			INSERT INTO lesson_test_answer_operations (operation_key, session_id, learner_id, lesson_id, question_id, choice_index, response_payload)
			VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5, $6, $7)`,
			a.opKey, a.sessionID, a.owner, a.lessonID, a.served.QuestionID, a.body, payload); err != nil {
			fail()
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		http.Error(w, `{"error":"commit failed"}`, http.StatusInternalServerError)
		return
	}
	*committed = true
	if s.opts.Events != nil {
		emit("review_question_answered", map[string]any{
			"source": "api", "platform": "web", "app_version": testAppVersion(r),
			"lesson_id": a.lessonID, "source_lesson_id": a.served.SourceLessonID, "correct": a.correct,
		})
	}
	writeJSON(w, http.StatusOK, resp)
}
