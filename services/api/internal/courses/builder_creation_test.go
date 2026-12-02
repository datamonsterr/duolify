package courses

import (
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

func TestBuilderCreationTransitions(t *testing.T) {
	allowed := map[string][]string{
		creationQueued:      {creationCourseSaved, creationFailed},
		creationCourseSaved: {creationGenerating, creationValidated, creationFailed},
		creationGenerating:  {creationCourseSaved, creationValidated, creationFailed},
		creationValidated:   {creationCompleted, creationFailed},
		creationFailed:      {creationQueued, creationCourseSaved, creationValidated},
		creationCompleted:   {},
	}
	states := []string{creationQueued, creationCourseSaved, creationGenerating, creationValidated, creationCompleted, creationFailed}
	for _, from := range states {
		for _, to := range states {
			want := from == to
			for _, ok := range allowed[from] {
				want = want || ok == to
			}
			if got := creationTransitionAllowed(from, to); got != want {
				t.Errorf("%s -> %s: got %v want %v", from, to, got, want)
			}
		}
	}
	if creationTransitionAllowed("bogus", creationQueued) {
		t.Fatal("unknown state transitions")
	}
	// Retry never goes backwards past saved or validated work.
	for _, c := range []struct {
		course, validated bool
		want              string
	}{{false, false, creationQueued}, {true, false, creationCourseSaved}, {true, true, creationValidated}, {false, true, creationValidated}} {
		if got := creationResumeState(c.course, c.validated); got != c.want || !creationTransitionAllowed(creationFailed, got) {
			t.Errorf("resume(%v,%v)=%s want %s", c.course, c.validated, got, c.want)
		}
	}
	// Every job state projects onto an edge the session state machine allows.
	for _, c := range []struct {
		job    string
		course bool
		want   string
	}{{creationQueued, false, "creating"}, {creationCourseSaved, true, "preview_generating"}, {creationGenerating, true, "preview_generating"}, {creationValidated, true, "preview_generating"}, {creationCompleted, true, "preview_ready"}, {creationFailed, false, "create_failed"}, {creationFailed, true, "preview_failed"}} {
		if got := creationSessionState(c.job, c.course); got != c.want {
			t.Errorf("session state of %s/%v = %s want %s", c.job, c.course, got, c.want)
		}
	}
	for _, edge := range [][2]string{{"plan_ready", "creating"}, {"creating", "preview_generating"}, {"creating", "create_failed"}, {"create_failed", "creating"}, {"preview_generating", "preview_ready"}, {"preview_generating", "preview_failed"}, {"preview_failed", "preview_generating"}} {
		if !builderTransition(edge[0], edge[1]) {
			t.Errorf("session edge %s -> %s missing", edge[0], edge[1])
		}
	}
	// Lesson 1 never skips the preview or reaches building without an approval.
	if builderTransition("creating", "preview_ready") || builderTransition("preview_generating", "building") {
		t.Fatal("creation skips a state")
	}
}

func previewLesson() *enginev1.Lesson {
	return &enginev1.Lesson{
		Slides: []*enginev1.Slide{{SlideId: "s1", Html: `<div id="root"><h1>Eclipses</h1></div>`, DurationMs: 3000, Narration: "Shadows line up.", TopicIds: []string{"eclipse"}}},
		Test:   []*enginev1.Question{{QuestionId: "q1", TopicId: "eclipse", Prompt: "What lines up?", Choices: []string{"Shadows", "Clouds"}, AnswerIndex: 0, Explanation: "Shadows line up."}},
		VariantPool: []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
			{QuestionId: "v1", TopicId: "eclipse", VariantOf: "q1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
		}}},
	}
}

func TestPreviewRequiresValidLessonAndRetryPool(t *testing.T) {
	if err := validatePreviewLesson(previewLesson()); err != nil {
		t.Fatalf("valid lesson refused: %v", err)
	}
	cases := map[string]func(l *enginev1.Lesson){
		"nil lesson":         nil,
		"no slides":          func(l *enginev1.Lesson) { l.Slides = nil },
		"slide without root": func(l *enginev1.Lesson) { l.Slides[0].Html = `<p>no root</p>` },
		"script in slide":    func(l *enginev1.Lesson) { l.Slides[0].Html = `<div id="root"><script>x()</script></div>` },
		"no test":            func(l *enginev1.Lesson) { l.Test = nil },
		"no retry pool":      func(l *enginev1.Lesson) { l.VariantPool = nil },
		"empty retry pool":   func(l *enginev1.Lesson) { l.VariantPool[0].Variants = nil },
		"pool for other topic": func(l *enginev1.Lesson) {
			l.VariantPool[0].TopicId = "other"
			l.Slides[0].TopicIds = []string{"eclipse", "other"}
		},
		"answer out of bounds":  func(l *enginev1.Lesson) { l.Test[0].AnswerIndex = 5 },
		"untaught tested topic": func(l *enginev1.Lesson) { l.Slides[0].TopicIds = []string{"other"} },
	}
	for name, mutate := range cases {
		lesson := previewLesson()
		if mutate == nil {
			lesson = nil
		} else {
			mutate(lesson)
		}
		if validatePreviewLesson(lesson) == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

func TestBuilderPlanHasTheDesignsFiveSteps(t *testing.T) {
	steps := builderPlanSteps()
	want := []string{"plan", "create", "preview", "review", "build"}
	states := []string{"done", "now", "next", "next", "next"}
	if len(steps) != len(want) {
		t.Fatalf("%d steps", len(steps))
	}
	for i, step := range steps {
		m := step.(map[string]any)
		if m["id"] != want[i] || m["state"] != states[i] {
			t.Errorf("step %d: %v", i, m)
		}
	}
}
