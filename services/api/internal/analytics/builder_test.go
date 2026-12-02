package analytics

import (
	"os"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"
)

const builderSpec = "../../../../openspec/changes/course-builder-chat/specs/analytics/spec.md"

// builder_event_allowlist: the Go registry and the spec catalogue name the same events, owners and
// properties, so an event or property cannot be emitted without being specified.
func TestBuilderEventAllowlistMatchesSpec(t *testing.T) {
	raw, err := os.ReadFile(builderSpec)
	if err != nil {
		t.Skip("spec not available (archived change):", err)
	}
	row := regexp.MustCompile("^\\| `(builder_[a-z_]+)` \\| (API|client|api|Client) \\| ([^|]*)\\|$")
	want := map[string][]string{}
	owners := map[string]string{}
	for _, line := range strings.Split(string(raw), "\n") {
		m := row.FindStringSubmatch(strings.TrimSpace(line))
		if m == nil {
			continue
		}
		var props []string
		for _, p := range strings.Split(m[3], ",") {
			if p = strings.TrimSpace(p); p != "" {
				props = append(props, p)
			}
		}
		sort.Strings(props)
		want[m[1]], owners[m[1]] = props, strings.ToLower(m[2])
	}
	if len(want) == 0 {
		t.Fatal("no catalogue rows parsed")
	}
	got := BuilderEventSchema()
	if len(got) != len(want) {
		t.Fatalf("registry has %d events, spec %d", len(got), len(want))
	}
	for name, props := range want {
		g, ok := got[name]
		if !ok {
			t.Errorf("spec event %s missing from the registry", name)
			continue
		}
		if g.Owner != owners[name] || !reflect.DeepEqual(g.Props, props) {
			t.Errorf("%s: registry %v/%v, spec %v/%v", name, g.Owner, g.Props, owners[name], props)
		}
		if allowlisted(name) != (g.Owner == "api") {
			t.Errorf("%s: allowlisted=%v for owner %s", name, allowlisted(name), g.Owner)
		}
	}
}

// Free text, unknown IDs, URLs and negative counts never survive the property filter.
func TestBuilderPropertiesDropFreeText(t *testing.T) {
	const id = "11111111-1111-4111-8111-111111111111"
	input := map[string]any{
		"source": "api", "platform": "web", "app_version": "1.0.0",
		"checkpoint_id": "my secret topic", "topic": "Kafka internals", "feedback": "make it shorter",
		"answer_revision": 3, "selected_count": -1, "event_id": "has spaces and text", "html": "<b>x</b>", "url": "https://x.test/a",
		"chip_ids": []string{"short", "make it funny", "short"}, "rationale": "because",
		"reason_id": "provider said: 401", "version_id": "not-a-uuid", "base_version_id": id,
	}
	for _, event := range []string{"builder_answer_saved", "builder_revision_requested", "builder_revision_failed"} {
		out := safeProperties(event, input)
		for k, v := range out {
			if k == "source" || k == "platform" || k == "app_version" {
				continue
			}
			if _, ok := builderEvents[event].props[k]; !ok {
				t.Errorf("%s leaked %s=%v", event, k, v)
			}
		}
		for _, bad := range []string{"checkpoint_id", "topic", "feedback", "html", "url", "rationale", "reason_id", "version_id", "event_id", "selected_count"} {
			if _, ok := out[bad]; ok {
				t.Errorf("%s kept %s", event, bad)
			}
		}
	}
	out := safeProperties("builder_revision_requested", input)
	if !reflect.DeepEqual(out["chip_ids"], []string{"short"}) || out["base_version_id"] != id {
		t.Fatalf("chip filtering or ID lost: %v", out)
	}
	if out := safeProperties("builder_answer_saved", map[string]any{"source": "api", "platform": "web", "app_version": "1", "checkpoint_id": "duration", "answer_revision": 2}); out["checkpoint_id"] != "duration" || out["answer_revision"] != 2 {
		t.Fatalf("registered values dropped: %v", out)
	}
}

// $ai_generation keeps its closed funding IDs only.
func TestBuilderUsageFundingModeIsClosed(t *testing.T) {
	base := map[string]any{"source": "api", "platform": "web", "app_version": "1", "task": "builder_preview", "request_id": "11111111-1111-4111-8111-111111111111"}
	base["funding_mode"] = "platform"
	if out := safeProperties("$ai_generation", base); out["funding_mode"] != "platform" || out["request_id"] == nil {
		t.Fatal("platform funding dropped", out)
	}
	base["funding_mode"], base["request_id"] = "sk-secret", "free text"
	if out := safeProperties("$ai_generation", base); out["funding_mode"] != nil || out["request_id"] != nil {
		t.Fatal("unregistered funding or request id kept", out)
	}
}
