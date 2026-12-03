package credits

import (
	"context"
	"testing"
)

func TestApplyLessonGenerationProperties(t *testing.T) {
	t.Run("lesson_content records plan_present from context", func(t *testing.T) {
		for _, want := range []bool{true, false} {
			props := map[string]any{"feature": "lesson_content"}
			applyLessonGenerationProperties(WithLessonPlanPresent(context.Background(), want), "lesson_content", props)
			if got, ok := props["plan_present"].(bool); !ok || got != want {
				t.Fatalf("plan_present=%v (ok=%v), want %v", props["plan_present"], ok, want)
			}
		}
		props := map[string]any{"feature": "lesson_content"}
		applyLessonGenerationProperties(context.Background(), "lesson_content", props)
		if got, ok := props["plan_present"].(bool); !ok || got {
			t.Fatalf("unset context plan_present=%v (ok=%v), want false", props["plan_present"], ok)
		}
	})

	t.Run("other features omit plan_present even when context is annotated", func(t *testing.T) {
		ctx := WithLessonPlanPresent(context.Background(), true)
		for _, action := range []string{"preview", "outline", "outline_replan", "outline_chat_change", "quick_note", "tutor_short", "tutor_long"} {
			props := map[string]any{"feature": action}
			applyLessonGenerationProperties(ctx, action, props)
			if _, exists := props["plan_present"]; exists {
				t.Fatalf("action %q must omit plan_present, got %+v", action, props)
			}
		}
	})
}
