package lessontest

import (
	"testing"
	"time"
)

func TestParseConfidence(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want string
		ok   bool
	}{
		{"", "none", true},
		{"none", "none", true},
		{"sure", "sure", true},
		{"think_so", "think_so", true},
		{"guess", "guess", true},
		{"SURE", "", false},
		{"maybe", "", false},
	} {
		got, err := ParseConfidence(tc.in)
		if (err == nil) != tc.ok {
			t.Fatalf("ParseConfidence(%q) err=%v, want ok=%v", tc.in, err, tc.ok)
		}
		if got != tc.want {
			t.Fatalf("ParseConfidence(%q)=%q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestReviewScheduleProgressionAndRetirement(t *testing.T) {
	now := time.Date(2026, 12, 7, 20, 30, 0, 0, time.UTC)

	step, successes, due := InitialReviewSchedule(now, "UTC")
	if step != 1 || successes != 0 || !due.Equal(time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("initial=(%d,%d,%v)", step, successes, due)
	}

	// Session 1 first-try correct: 1 -> 3
	s1, ok1, d1, ret1 := NextReviewSchedule(due, "UTC", step, successes, true)
	if s1 != 3 || ok1 != 1 || ret1 || !d1.Equal(time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("session1=(%d,%d,%v,%v)", s1, ok1, d1, ret1)
	}

	// Miss at step 3 resets to step 1 due +1d, successes=0
	ms, mok, md, mret := NextReviewSchedule(d1, "UTC", s1, ok1, false)
	if ms != 1 || mok != 0 || mret || !md.Equal(time.Date(2026, 12, 12, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("miss=(%d,%d,%v,%v)", ms, mok, md, mret)
	}

	// 3 separate sessions with first-try correct recall: 1->3 (1), 3->7 (2), 7->21 (3, retired)
	s, ok := 1, 0
	tCur := md
	var retired bool
	for i, wantStep := range []int{3, 7, 21} {
		s, ok, tCur, retired = NextReviewSchedule(tCur, "UTC", s, ok, true)
		if s != wantStep || ok != i+1 {
			t.Fatalf("step %d: got (%d,%d), want (%d,%d)", i+1, s, ok, wantStep, i+1)
		}
		if retired != (i == 2) {
			t.Fatalf("step %d: retired=%v, want %v", i+1, retired, i == 2)
		}
	}
}

func TestSelectReviewQuestions(t *testing.T) {
	base := time.Date(2026, 12, 7, 0, 0, 0, 0, time.UTC)
	mk := func(course, lesson, topic string, dueOffset time.Duration, n int) DueTopicVariants {
		var variants []StoredVariant
		for i := range n {
			variants = append(variants, StoredVariant{
				PoolQuestionID: topic + "-v" + string(rune('1'+i)),
				CourseID:       course,
				CourseTitle:    "Course " + course,
				LessonID:       lesson,
				LessonTitle:    "Lesson " + lesson,
				TopicID:        topic,
				Prompt:         topic + " prompt",
				Choices:        []string{"A", "B"},
				AnswerIndex:    0,
				Explanation:    "Because.",
			})
		}
		return DueTopicVariants{
			CourseID: course,
			LessonID: lesson,
			TopicID:  topic,
			DueAt:    base.Add(dueOffset),
			Variants: variants,
		}
	}

	// Two courses, oldest due first, 3 variants on t1 (must cap at <=2 per topic), mixed across courses.
	due := []DueTopicVariants{
		mk("c1", "l1", "t1", 0, 3),
		mk("c1", "l1", "t2", time.Minute, 2),
		mk("c2", "l2", "t3", 2*time.Minute, 2),
		mk("c2", "l3", "t4", 3*time.Minute, 2),
		mk("c1", "l4", "t5", 4*time.Minute, 2),
		mk("c2", "l5", "t6", 5*time.Minute, 2),
	}

	picked := SelectReviewQuestions(due, 10, 2)
	if len(picked) != 10 {
		t.Fatalf("picked=%d, want 10", len(picked))
	}
	perTopic := map[string]int{}
	coursesSeen := map[string]bool{}
	for _, q := range picked {
		perTopic[q.TopicID]++
		coursesSeen[q.CourseID] = true
	}
	for topic, count := range perTopic {
		if count > 2 {
			t.Fatalf("topic %s count=%d > 2", topic, count)
		}
	}
	if !coursesSeen["c1"] || !coursesSeen["c2"] {
		t.Fatalf("expected mixed courses, got %v", coursesSeen)
	}
	// First two questions should not all come from one course when both courses have due topics.
	if picked[0].CourseID == picked[1].CourseID {
		t.Fatalf("expected interleaved courses at start, got %q then %q", picked[0].CourseID, picked[1].CourseID)
	}
}

func TestRotateReviewVariantsPrefersLeastRecentlyUsed(t *testing.T) {
	base := time.Date(2026, 12, 8, 0, 0, 0, 0, time.UTC)
	variants := []StoredVariant{{PoolQuestionID: "v1"}, {PoolQuestionID: "v2"}, {PoolQuestionID: "v3"}}
	usage := map[string]VariantUsage{
		"v1": {Count: 2, LastAt: base.Add(time.Hour)},
		"v2": {Count: 1, LastAt: base},
	}
	got := RotateVariants(variants, usage)
	if got[0].PoolQuestionID != "v3" || got[1].PoolQuestionID != "v2" || got[2].PoolQuestionID != "v1" {
		t.Fatalf("rotation=%v", got)
	}
	// Equal usage keeps stored order; the input slice is not mutated.
	tie := RotateVariants(variants, nil)
	if tie[0].PoolQuestionID != "v1" || variants[0].PoolQuestionID != "v1" {
		t.Fatalf("tie=%v", tie)
	}
	// Oldest last use wins on equal counts.
	older := RotateVariants(variants, map[string]VariantUsage{
		"v1": {Count: 1, LastAt: base.Add(time.Hour)},
		"v2": {Count: 1, LastAt: base},
		"v3": {Count: 1, LastAt: base.Add(2 * time.Hour)},
	})
	if older[0].PoolQuestionID != "v2" {
		t.Fatalf("older=%v", older)
	}
}
