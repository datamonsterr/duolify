package courses

import (
	"slices"
	"testing"
)

// approved_build_order: Lessons build in outline order, unit by unit, and ordinal 0 is Lesson 1.
func TestApprovedBuildOrder(t *testing.T) {
	plan := BuilderPlan{Units: []PlanUnit{
		{ID: "u1", Title: "One", Lessons: []PlanLesson{{ID: "a", Title: "A"}, {ID: "b", Title: "B"}}},
		{ID: "u2", Title: "Two", Lessons: []PlanLesson{{ID: "c", Title: "C"}}},
		{ID: "u3", Title: "Empty"},
		{ID: "u4", Title: "Four", Lessons: []PlanLesson{{ID: "d", Title: "D"}, {ID: "e", Title: "E"}}},
	}}
	steps := approvedBuildOrder(plan)
	var got []string
	for i, step := range steps {
		if step.Ordinal != i {
			t.Fatalf("ordinal %d at position %d", step.Ordinal, i)
		}
		got = append(got, step.AuthoredID)
	}
	if want := []string{"a", "b", "c", "d", "e"}; !slices.Equal(got, want) {
		t.Fatalf("order %v, want %v", got, want)
	}
	if last := steps[len(steps)-1]; last.Unit != 3 || last.Lesson != 1 || last.Title != "E" {
		t.Fatalf("last step %+v", last)
	}
	if len(approvedBuildOrder(BuilderPlan{})) != 0 {
		t.Fatal("empty plan has steps")
	}
}

// completed_lesson_is_not_regenerated: an installed Lesson is never picked again, a validated one is
// picked only to be installed, and the build resumes at the first unfinished Lesson.
func TestCompletedLessonIsNotRegenerated(t *testing.T) {
	cases := []struct {
		name   string
		states []string
		next   int
		more   bool
	}{
		{"nothing built", []string{"pending", "pending", "pending"}, 0, true},
		{"resume after a restart", []string{"installed", "installed", "pending", "pending"}, 2, true},
		{"validated is installed, not regenerated", []string{"installed", "validated", "pending"}, 1, true},
		{"gap is refilled first", []string{"installed", "pending", "installed"}, 1, true},
		{"all installed", []string{"installed", "installed"}, 0, false},
		{"none", nil, 0, false},
	}
	for _, c := range cases {
		next, more := nextUnfinished(c.states)
		if more != c.more || (more && next != c.next) {
			t.Fatalf("%s: got (%d, %v), want (%d, %v)", c.name, next, more, c.next, c.more)
		}
		if more && c.states[next] == "installed" {
			t.Fatalf("%s: picked an installed Lesson", c.name)
		}
	}
}

func TestBuildProgressStaysBounded(t *testing.T) {
	for _, total := range []int{0, 1, 7, 20, 21, 60, 300} {
		published := 0
		stride := buildStride(total)
		for done := 0; done <= total; done++ {
			if done == 0 || done == total || done%stride == 0 {
				published++
			}
		}
		if published > buildProgressTurns+2 {
			t.Fatalf("%d lessons publish %d progress turns", total, published)
		}
	}
}

func TestInstalledRemainingIgnoresLessonOne(t *testing.T) {
	rows := []buildLessonRow{{Ordinal: 0, State: "installed"}, {Ordinal: 1, State: "installed"}, {Ordinal: 2, State: "validated"}, {Ordinal: 3, State: "pending"}}
	if got := installedRemaining(rows); got != 1 {
		t.Fatalf("installed remaining %d", got)
	}
}
