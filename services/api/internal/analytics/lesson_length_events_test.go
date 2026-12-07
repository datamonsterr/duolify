package analytics

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

// The PostHog test double receives only closed lengths, ids, surfaces and a Credit count.
func TestLessonLengthEventsAreCataloguedAndTextFree(t *testing.T) {
	var mu sync.Mutex
	var received []map[string]any
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		var body struct {
			Batch []map[string]any `json:"batch"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		mu.Lock()
		received = append(received, body.Batch...)
		mu.Unlock()
	}))
	defer server.Close()
	const owner = "a1111111-1111-4111-8111-111111111111"
	events, err := NewWithOptions("fixture", server.URL, Options{Consent: allowConsent})
	if err != nil {
		t.Fatal(err)
	}
	base := func(extra map[string]any) map[string]any {
		props := map[string]any{"source": "api", "platform": "web", "app_version": "1.0.0", "course_id": "c1", "note": "PRIVATE_LEARNER_TEXT"}
		for k, v := range extra {
			props[k] = v
		}
		return props
	}
	_ = events.Capture(owner, "lesson_length_changed", base(map[string]any{"from": "medium", "to": "long"}))
	_ = events.Capture(owner, "lesson_estimate_shown", base(map[string]any{"lesson_length": "short", "credits": 190, "surface": "course_settings"}))
	// Free-form values are dropped, never forwarded.
	_ = events.Capture(owner, "lesson_length_changed", base(map[string]any{"from": "PRIVATE_LEARNER_TEXT", "to": "huge"}))
	_ = events.Capture(owner, "lesson_estimate_shown", base(map[string]any{"lesson_length": "PRIVATE_LEARNER_TEXT", "surface": "PRIVATE_LEARNER_TEXT"}))
	if err = events.Close(); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()
	if len(received) != 4 {
		t.Fatalf("events: %v", received)
	}
	for _, event := range received {
		raw, _ := json.Marshal(event)
		if strings.Contains(string(raw), "PRIVATE_LEARNER_TEXT") {
			t.Fatalf("text leaked: %s", raw)
		}
	}
	props := func(i int) map[string]any { return received[i]["properties"].(map[string]any) }
	if received[0]["event"] != "lesson_length_changed" || props(0)["from"] != "medium" || props(0)["to"] != "long" || props(0)["course_id"] != "c1" {
		t.Fatal(received[0])
	}
	if received[1]["event"] != "lesson_estimate_shown" || props(1)["lesson_length"] != "short" || props(1)["credits"] != float64(190) || props(1)["surface"] != "course_settings" {
		t.Fatal(received[1])
	}
	for _, i := range []int{2, 3} {
		for _, key := range []string{"from", "to", "lesson_length", "surface"} {
			if _, ok := props(i)[key]; ok {
				t.Fatalf("%s forwarded: %v", key, received[i])
			}
		}
	}
}
