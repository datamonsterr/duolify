package lessontest

import (
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

type recordedEvent struct {
	owner string
	name  string
	props map[string]any
}

type captureEvents struct {
	events []recordedEvent
}

func (c *captureEvents) Capture(owner, event string, properties map[string]any) error {
	c.events = append(c.events, recordedEvent{owner: owner, name: event, props: properties})
	return nil
}

func (c *captureEvents) Close() error { return nil }

func TestEmitGenerationAnalyticsRecordsInteractionCardsUnavailable(t *testing.T) {
	ev := &captureEvents{}
	svc := New(Options{Events: ev})
	lesson := &enginev1.Lesson{
		Slides:                        []*enginev1.Slide{{SlideId: "s1", DurationMs: 3000}},
		InteractionsUnavailableReason: "invalid_output",
	}
	svc.emitGenerationAnalytics(t.Context(), "owner-1", "course-1", "lesson-1", lesson, nil, nil)

	if len(ev.events) != 2 {
		t.Fatalf("got %d events, want 2: %+v", len(ev.events), ev.events)
	}
	if ev.events[0].name != "lesson_generated" {
		t.Fatalf("event[0] = %q, want lesson_generated", ev.events[0].name)
	}
	if ev.events[1].name != "interaction_cards_unavailable" {
		t.Fatalf("event[1] = %q, want interaction_cards_unavailable", ev.events[1].name)
	}
	if got := ev.events[1].props["reason_code"]; got != "invalid_output" {
		t.Fatalf("reason_code = %v, want invalid_output", got)
	}

	ev.events = nil
	lesson.InteractionsUnavailableReason = ""
	svc.emitGenerationAnalytics(t.Context(), "owner-1", "course-1", "lesson-1", lesson, nil, nil)
	if len(ev.events) != 1 || ev.events[0].name != "lesson_generated" {
		t.Fatalf("expected only lesson_generated when cards succeeded, got %+v", ev.events)
	}
}
