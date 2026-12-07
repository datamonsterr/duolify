package lessontest

import (
	"testing"
	"time"
)

func TestRankReviewCandidatesWeakestThenOldestPass(t *testing.T) {
	now := time.Now()
	c := []reviewCandidate{
		{lessonID: "l2", topicID: "new-clean", wrong: 0, passedAt: now},
		{lessonID: "l1", topicID: "old-clean", wrong: 0, passedAt: now.Add(-48 * time.Hour)},
		{lessonID: "l2", topicID: "weak", wrong: 3, passedAt: now},
		{lessonID: "l1", topicID: "weaker", wrong: 4, passedAt: now.Add(-1 * time.Hour)},
	}
	rankReviewCandidates(c)
	got := []string{c[0].topicID, c[1].topicID, c[2].topicID, c[3].topicID}
	want := []string{"weaker", "weak", "old-clean", "new-clean"}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("order = %v, want %v", got, want)
		}
	}
}

func TestReviewQueueMarksKindAndKeepsSourceLessonPrivate(t *testing.T) {
	q := reviewQueue([]reviewQuestion{{QuestionID: "x", SourceLessonID: "l1", TopicID: "t", Prompt: "p", Choices: []string{"a", "b"}, AnswerIndex: 1, Explanation: "secret"}})
	if len(q) != 1 || q[0].Kind != "review" || q[0].SourceLessonID != "l1" || q[0].IsVariant {
		t.Fatalf("queue = %+v", q)
	}
	pub := publicQueue(q)[0]
	if pub.Kind != "review" {
		t.Fatalf("public kind = %q", pub.Kind)
	}
}
