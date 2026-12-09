package courses_test

import (
	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"strings"
	"testing"
)

func TestValidatePreview(t *testing.T) {
	good := func() *enginev1.PreviewCourseResponse {
		return &enginev1.PreviewCourseResponse{SampleOutline: &enginev1.CourseOutline{Title: "Sample", Units: []*enginev1.Unit{{Title: "Unit", Lessons: []*enginev1.LessonRef{{Title: "Lesson", Goal: "Learn"}}}}}, ExampleSlides: []*enginev1.Slide{{SlideId: "slide", Html: `<div id="root">Example</div>`, Narration: "Example", DurationMs: 1000}}}
	}
	if courses.ValidatePreview(good()) != nil {
		t.Fatal("valid rejected")
	}
	for _, mutate := range []func(*enginev1.PreviewCourseResponse){func(r *enginev1.PreviewCourseResponse) { r.SampleOutline.Title = " " }, func(r *enginev1.PreviewCourseResponse) { r.SampleOutline.Units[0].Lessons[0].Goal = "" }, func(r *enginev1.PreviewCourseResponse) { r.ExampleSlides = nil }, func(r *enginev1.PreviewCourseResponse) {
		r.ExampleSlides[0].Html = `<iframe src="https://evil.test"></iframe>`
	}, func(r *enginev1.PreviewCourseResponse) { r.ExampleSlides[0].Narration = "" }} {
		r := good()
		mutate(r)
		if courses.ValidatePreview(r) == nil {
			t.Fatal("invalid accepted")
		}
	}
	if courses.ValidatePreview(nil) == nil {
		t.Fatal("nil accepted")
	}
}

func TestValidatePreviewClarifyingQuestions(t *testing.T) {
	good := func(questions ...*enginev1.ClarifyingQuestion) *enginev1.PreviewCourseResponse {
		return &enginev1.PreviewCourseResponse{SampleOutline: &enginev1.CourseOutline{Title: "Sample", Units: []*enginev1.Unit{{Title: "Unit", Lessons: []*enginev1.LessonRef{{Title: "Lesson", Goal: "Learn"}}}}}, ExampleSlides: []*enginev1.Slide{{SlideId: "slide", Html: `<div id="root">Example</div>`, Narration: "Example", DurationMs: 1000}}, ClarifyingQuestions: questions}
	}
	q := func(id string, options ...string) *enginev1.ClarifyingQuestion {
		return &enginev1.ClarifyingQuestion{QuestionId: id, Text: "How much do you know?", Options: options}
	}
	for name, ok := range map[string]*enginev1.PreviewCourseResponse{
		"none":  good(),
		"one":   good(q("prior", "None", "Some")),
		"three": good(q("a", "x", "y"), q("b", "x", "y", "z", "w"), q("c", "x", "y")),
	} {
		if err := courses.ValidatePreview(ok); err != nil {
			t.Fatal(name, "valid rejected", err)
		}
	}
	// Questions are optional: invalid ones never fail the preview, they are dropped whole.
	for name, bad := range map[string]*enginev1.PreviewCourseResponse{
		"four questions": good(q("a", "x", "y"), q("b", "x", "y"), q("c", "x", "y"), q("d", "x", "y")),
		"five options":   good(q("a", "1", "2", "3", "4", "5")),
		"one option":     good(q("a", "1")),
		"duplicate id":   good(q("a", "x", "y"), q("a", "x", "y")),
		"blank id":       good(q(" ", "x", "y")),
		"blank text":     good(&enginev1.ClarifyingQuestion{QuestionId: "a", Text: " ", Options: []string{"x", "y"}}),
		"blank option":   good(q("a", "x", " ")),
		"long option":    good(q("a", "x", strings.Repeat("y", courses.MaxClarifyOption+1))),
	} {
		if err := courses.ValidatePreview(bad); err != nil {
			t.Fatal(name, "preview must stay valid", err)
		}
		courses.DropInvalidClarifyingQuestions(bad)
		if len(bad.ClarifyingQuestions) != 0 || bad.SampleOutline == nil || len(bad.ExampleSlides) == 0 {
			t.Fatal(name, "invalid questions kept or preview damaged")
		}
	}
	kept := good(q("a", "x", "y"), q("b", "x", "y"))
	courses.DropInvalidClarifyingQuestions(kept)
	if len(kept.ClarifyingQuestions) != 2 {
		t.Fatal("valid questions dropped")
	}
}

func TestOutlineClarifyKillSwitchDropsPreviewQuestions(t *testing.T) {
	preview := func() *enginev1.PreviewCourseResponse {
		return &enginev1.PreviewCourseResponse{ClarifyingQuestions: []*enginev1.ClarifyingQuestion{{QuestionId: "a", Text: "How much?", Options: []string{"x", "y"}}}}
	}
	on, off := preview(), preview()
	courses.New(courses.Options{}).FilterClarifying(on)
	courses.New(courses.Options{OutlineClarifyDisabled: true}).FilterClarifying(off)
	if len(on.ClarifyingQuestions) != 1 || len(off.ClarifyingQuestions) != 0 {
		t.Fatal("kill switch", len(on.ClarifyingQuestions), len(off.ClarifyingQuestions))
	}
}
