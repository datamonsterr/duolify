package analytics

import (
	"reflect"
	"testing"
)

func TestInteractionCardEventsKeepOnlyTextFreeProperties(t *testing.T) {
	const lesson = "f3333333-3333-4333-8333-333333333333"
	private := map[string]any{"answer": "private learner text", "prompt": "private", "choice": "private", "text": "private"}
	with := func(fields map[string]any) map[string]any {
		out := map[string]any{"source": "api", "platform": "web", "app_version": "1.0.0"}
		for k, v := range private {
			out[k] = v
		}
		for k, v := range fields {
			out[k] = v
		}
		return out
	}
	base := map[string]any{"source": "api", "platform": "web", "app_version": "1.0.0", "lesson_id": lesson}
	expect := func(fields map[string]any) map[string]any {
		out := map[string]any{}
		for k, v := range base {
			out[k] = v
		}
		for k, v := range fields {
			out[k] = v
		}
		return out
	}
	for _, tc := range []struct {
		event string
		in    map[string]any
		want  map[string]any
	}{
		{"guess_first_answered", with(map[string]any{"lesson_id": lesson, "correct": false, "skipped": false}), expect(map[string]any{"correct": false, "skipped": false})},
		{"explain_why_submitted", with(map[string]any{"lesson_id": lesson, "coverage": 0.5, "skipped": false, "input": "voice"}), expect(map[string]any{"coverage": 0.5, "skipped": false, "input": "voice"})},
		{"explain_why_submitted", with(map[string]any{"lesson_id": lesson, "coverage": 2.0, "skipped": true, "input": "typed"}), expect(map[string]any{"skipped": true})},
		{"free_recall_submitted", with(map[string]any{"lesson_id": lesson, "coverage": 1.0, "skipped": false, "input": "voice"}), expect(map[string]any{"coverage": 1.0, "skipped": false})},
		{"interaction_cards_unavailable", with(map[string]any{"course_id": lesson, "lesson_id": lesson, "reason_code": "invalid_output"}), expect(map[string]any{"course_id": lesson, "reason_code": "invalid_output"})},
		{"interaction_cards_unavailable", with(map[string]any{"lesson_id": lesson, "reason_code": "raw provider error text"}), expect(map[string]any{})},
	} {
		if !allowlisted(tc.event) {
			t.Fatalf("%s is not allowlisted", tc.event)
		}
		if got := safeProperties(tc.event, tc.in); !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("%s: got %v want %v", tc.event, got, tc.want)
		}
	}
}
