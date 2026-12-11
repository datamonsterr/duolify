package lessontest_test

import (
	"os"
	"strings"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/courses"
	"github.com/datamonsterr/duolify/services/api/internal/lessontest"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"github.com/datamonsterr/duolify/services/api/internal/sharing"
)

func TestCompiledStudioCodeSlide(t *testing.T) {
	const origin = "https://assets.example.test"
	raw, err := os.ReadFile("../../../../engine/studio/registry/widget/code@1/compiled.html")
	if err != nil {
		t.Fatal(err)
	}
	document := string(raw)
	if !strings.Contains(document, `data-literal>&#`) {
		t.Fatal("compiled fixture must exercise decimal character references")
	}
	slide := &enginev1.Slide{
		SlideId: "show", Html: document, DurationMs: 12000, Narration: "We start from zero.",
		TopicIds: []string{"running-total"},
	}
	lesson := &enginev1.Lesson{
		Slides: []*enginev1.Slide{slide},
		Test: []*enginev1.Question{{
			QuestionId: "initial", TopicId: "running-total", Prompt: "Where does the total start?",
			Choices: []string{"Zero", "One"}, Explanation: "The total starts at zero.",
		}},
	}
	t.Run("compiled lesson", func(t *testing.T) {
		if err := lessontest.ValidateCompiledLesson(lesson); err != nil {
			t.Fatal(err)
		}
	})
	t.Run("model lesson", func(t *testing.T) {
		if err := lessontest.ValidateGeneratedLesson(lesson); err == nil {
			t.Fatal("the model lesson path accepted a Studio document")
		}
	})
	t.Run("model preview", func(t *testing.T) {
		preview := &enginev1.PreviewCourseResponse{
			SampleOutline: &enginev1.CourseOutline{
				Title: "Running totals",
				Units: []*enginev1.Unit{{
					Title: "Sums", Lessons: []*enginev1.LessonRef{{Title: "Totals", Goal: "Add prices"}},
				}},
			},
			ExampleSlides: []*enginev1.Slide{{
				SlideId: slide.SlideId, Html: `<div id="root">Running totals</div>`,
				DurationMs: slide.DurationMs, Narration: slide.Narration,
			}},
		}
		if err := courses.ValidatePreview(preview); err != nil {
			t.Fatalf("model preview control: %v", err)
		}
		preview.ExampleSlides[0].Html = document
		if err := courses.ValidatePreview(preview); err == nil {
			t.Fatal("the model preview path accepted a Studio document")
		}
	})
	t.Run("player object", func(t *testing.T) {
		prefix := "lessons/generated/studio-code"
		_, docs, err := player.GeneratedObjects(prefix, []player.GeneratedSlide{{
			ID: slide.SlideId, HTML: slide.Html, DurationMS: int(slide.DurationMs), Narration: slide.Narration,
		}}, origin)
		if err != nil {
			t.Fatal(err)
		}
		if got := string(docs[prefix+"/slide-0.html"]); got != document {
			t.Fatal("publication changed the compiled HTML")
		}
		if err := player.ValidateHTML(document, origin); err != nil {
			t.Fatalf("player read check: %v", err)
		}
	})
	t.Run("shared lesson object", func(t *testing.T) {
		prefix := "lessons/shared/studio-code"
		_, docs, err := sharing.LessonObjects(prefix, sharing.SnapshotLesson{Slides: []sharing.SnapshotSlide{{
			ID: slide.SlideId, HTML: document, DurationMS: int(slide.DurationMs), Narration: slide.Narration,
		}}}, 0, origin)
		if err != nil {
			t.Fatal(err)
		}
		if got := string(docs[prefix+"/slide-0.html"]); got != document {
			t.Fatal("sharing changed the compiled HTML")
		}
	})
}
