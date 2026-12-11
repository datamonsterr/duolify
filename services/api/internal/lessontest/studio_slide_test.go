package lessontest

import (
	"os"
	"strings"
	"testing"

	pb "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/player"
)

func TestGeneratedStudioSlidePublishesOnlyThePinnedPracticeRuntime(t *testing.T) {
	runtime, err := os.ReadFile("../../../../engine/crates/engine-studio/src/practice.js")
	if err != nil {
		t.Fatal(err)
	}
	const markup = `<style data-duolify-regions>#root {color: black}</style><div id="root"><p>Keep the ratio.</p><script>`
	document := markup + string(runtime) + "</script></div>"
	lesson := &pb.Lesson{
		Slides: []*pb.Slide{{SlideId: "scene-1", DurationMs: 6000, Html: document, Narration: "Keep the ratio.", TopicIds: []string{"ratios"}}},
		Test:   []*pb.Question{{QuestionId: "q", TopicId: "ratios", Prompt: "What keeps a ratio?", Choices: []string{"Scale both", "Scale one"}, Explanation: "Both quantities scale equally."}},
	}
	if err := ValidateGeneratedLesson(lesson); err != nil {
		t.Fatal(err)
	}
	if _, _, err := player.GeneratedObjects("lessons/generated/studio-test", []player.GeneratedSlide{{
		ID: "scene-1", HTML: document, Narration: "Keep the ratio.", DurationMS: 6000,
	}}, "https://assets.example.test"); err != nil {
		t.Fatal(err)
	}
	for _, untrusted := range []string{
		strings.Replace(document, "<script>", `<script src="/remote">`, 1),
		strings.Replace(document, "</script>", "alert(1)</script>", 1),
		strings.Replace(document, "</div>", "<script>alert(1)</script></div>", 1),
		strings.Replace(document, "</div>", "<script>"+string(runtime)+"</script></div>", 1),
	} {
		lesson.Slides[0].Html = untrusted
		if err := ValidateGeneratedLesson(lesson); err == nil {
			t.Fatal("accepted an untrusted script")
		}
	}
	const compiled = `<!doctype html><html><body><main id="root" data-background="bg:lab@1">Keep the ratio.</main>`
	lesson.Slides[0].Html = compiled + "<script>" + string(runtime) + "</script></body></html>"
	if err := ValidateCompiledLesson(lesson); err != nil {
		t.Fatal(err)
	}
	lesson.Slides[0].Html = compiled + "<script>alert(1)</script></body></html>"
	if err := ValidateCompiledLesson(lesson); err == nil {
		t.Fatal("accepted an untrusted script in a compiled Slide")
	}
}
