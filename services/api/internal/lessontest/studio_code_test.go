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
	t.Run("flagged generated lesson", func(t *testing.T) {
		// The flagged RPC projects the compiler document into the generated Slide body fragment.
		_, styled, _ := strings.Cut(document, "<style>")
		style, body, _ := strings.Cut(styled, "</style></head><body>")
		body, _, _ = strings.Cut(body, "</main>")
		fragment := "<style data-duolify-regions>" + style + "</style><div " +
			strings.TrimPrefix(body, "<main ") + "</div>"
		// A literal protocol-relative URL in a comment remains inert after HTML decoding.
		fragment = strings.Replace(fragment, "</code>", `<span data-literal>&#47;&#47;&#101;&#120;&#97;&#109;&#112;&#108;&#101;&#46;&#116;&#101;&#115;&#116;</span></code>`, 1)
		flagged := &enginev1.Lesson{
			Slides: []*enginev1.Slide{{
				SlideId: slide.SlideId, Html: fragment, DurationMs: slide.DurationMs,
				Narration: slide.Narration, TopicIds: slide.TopicIds,
			}},
			Test: lesson.Test,
		}
		if err := lessontest.ValidateGeneratedLesson(flagged); err != nil {
			t.Fatal(err)
		}
		_, _, err := player.GeneratedObjects("lessons/generated/flagged-code", []player.GeneratedSlide{{
			ID: slide.SlideId, HTML: fragment, DurationMS: int(slide.DurationMs), Narration: slide.Narration,
		}}, origin)
		if err != nil {
			t.Fatal(err)
		}
		active := strings.Replace(fragment, "<span data-literal>&#47;", `<img src="&#47;&#47;example.test/a"><span data-literal>&#47;`, 1)
		if err := player.ValidateHTML(active, origin); err == nil {
			t.Fatal("a URL in an attribute must still fail")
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
