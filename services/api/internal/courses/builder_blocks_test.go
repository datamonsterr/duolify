package courses

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func builderFixtures(t *testing.T) []json.RawMessage {
	t.Helper()
	raw, err := os.ReadFile("testdata/builder_turns.json")
	if err != nil {
		t.Fatal(err)
	}
	var turns []json.RawMessage
	if err = json.Unmarshal(raw, &turns); err != nil {
		t.Fatal(err)
	}
	return turns
}
func TestRejectUnknownBlockOrAction(t *testing.T) {
	for _, mutation := range []func(map[string]any){
		func(v map[string]any) { v["schema_version"] = 2 },
		func(v map[string]any) { v["blocks"].([]any)[0].(map[string]any)["type"] = "alignment.example" },
		func(v map[string]any) { v["blocks"].([]any)[0].(map[string]any)["payload_version"] = 2 },
		func(v map[string]any) {
			v["blocks"].([]any)[0].(map[string]any)["actions"].([]any)[0].(map[string]any)["kind"] = "spend"
		},
	} {
		var value map[string]any
		_ = json.Unmarshal(builderFixtures(t)[1], &value)
		mutation(value)
		raw, _ := json.Marshal(value)
		if _, err := DecodeBuilderTurn(raw); err == nil {
			t.Fatalf("accepted %s", raw)
		}
	}
}
func TestOneInteractiveBlockPerTurn(t *testing.T) {
	f := builderFixtures(t)
	turn, err := DecodeBuilderTurn(f[1])
	if err != nil {
		t.Fatal(err)
	}
	second, err := DecodeBuilderTurn(f[2])
	if err != nil {
		t.Fatal(err)
	}
	turn.Blocks = append(turn.Blocks, second.Blocks[0])
	if ValidateBuilderTurn(turn) == nil {
		t.Fatal("two questions accepted")
	}
	passive, err := DecodeBuilderTurn(f[7])
	if err != nil {
		t.Fatal(err)
	}
	turn.Blocks[1] = passive.Blocks[0]
	if err = ValidateBuilderTurn(turn); err != nil {
		t.Fatal(err)
	}
}
func TestBuilderCatalogueRoundTrip(t *testing.T) {
	for _, raw := range builderFixtures(t) {
		turn, err := DecodeBuilderTurn(raw)
		if err != nil {
			t.Fatal(err)
		}
		wire, err := BuilderTurnToProto(turn)
		if err != nil {
			t.Fatal(err)
		}
		got, err := BuilderTurnFromProto(wire)
		if err != nil {
			t.Fatal(err)
		}
		before, _ := json.Marshal(turn)
		after, _ := json.Marshal(got)
		if string(before) != string(after) {
			t.Fatalf("roundtrip %s != %s", before, after)
		}
	}
}
func TestBuilderEngineCannotAuthorLifecycle(t *testing.T) {
	f := builderFixtures(t)
	for i, raw := range f {
		turn, err := DecodeBuilderTurn(raw)
		if err != nil {
			t.Fatal(err)
		}
		wire, err := BuilderTurnToProto(turn)
		if err != nil {
			t.Fatal(err)
		}
		_, err = BuilderSuggestions(wire, func(string, string) bool { return true })
		allowed := i == 0 || i == 1 || i == 2 || i == 3 || i == 4
		if (err == nil) != allowed {
			t.Fatalf("type %d trusted=%v err=%v", i, allowed, err)
		}
	}
}
func TestRevisionFeedbackBounds(t *testing.T) {
	if ValidateBuilderFeedback(make([]byte, 65537), 100000) == nil {
		t.Fatal("unbounded feedback")
	}
	if ValidateBuilderFeedback([]byte("12345"), 4) == nil {
		t.Fatal("input guard bypass")
	}
}

func TestBuilderPayloadBounds(t *testing.T) {
	fixtures := builderFixtures(t)
	tests := []struct {
		name   string
		index  int
		change func(map[string]any)
	}{
		{"single_options", 1, func(p map[string]any) { p["options"] = []any{map[string]any{"id": "one", "label": "One"}} }},
		{"duplicate_options", 1, func(p map[string]any) { a := p["options"].([]any); a[1] = a[0] }},
		{"multi_bounds", 2, func(p map[string]any) { p["max"] = 3 }},
		{"unknown_selection", 2, func(p map[string]any) { p["selected_ids"] = []string{"missing"} }},
		{"scale_out_of_bounds", 3, func(p map[string]any) { p["value"] = 8 }},
		{"scale_arbitrary_field", 3, func(p map[string]any) { p["field"] = "price" }},
		{"missing_nullable", 4, func(p map[string]any) { delete(p, "selected_id") }},
		{"character_version", 4, func(p map[string]any) { p["character_refs"].([]any)[0].(map[string]any)["version"] = 0 }},
		{"receipt_summary", 5, func(p map[string]any) { p["summary"] = strings.Repeat("x", 501) }},
		{"plan_steps", 6, func(p map[string]any) { p["steps"] = make([]any, 9) }},
		{"progress_counts", 7, func(p map[string]any) { p["total_count"] = 0 }},
		{"quote_binding", 8, func(p map[string]any) { p["approval_action_id"] = "other-action" }},
		{"quote_date", 8, func(p map[string]any) { p["expires_at"] = "2030-02-30T00:00:00Z" }},
		{"partial_preview", 9, func(p map[string]any) { p["slide_count"] = 0 }},
		{"unknown_diff_kind", 10, func(p map[string]any) { p["changes"].([]any)[0].(map[string]any)["kind"] = "execute" }},
		{"provider_error", 11, func(p map[string]any) { p["reason_code"] = "provider leaked secret" }},
		{"checkpoint_counts", 12, func(p map[string]any) { p["completed_count"] = 4 }},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var value map[string]any
			_ = json.Unmarshal(fixtures[tt.index], &value)
			tt.change(value["blocks"].([]any)[0].(map[string]any)["payload"].(map[string]any))
			raw, _ := json.Marshal(value)
			if _, err := DecodeBuilderTurn(raw); err == nil {
				t.Fatal("invalid payload accepted")
			}
		})
	}
	for _, markdown := range []string{"<script>bad</script>", "[go](javascript:bad)", "![image](https://x)", "1. a\n2. b\n3. c\n4. d\n5. e\n6. f", strings.Repeat("x", 2001)} {
		turn, err := DecodeBuilderTurn(fixtures[0])
		if err != nil {
			t.Fatal(err)
		}
		turn.Blocks[0].Payload["markdown"] = markdown
		if ValidateBuilderTurn(turn) == nil {
			t.Fatal("unsafe rich text accepted")
		}
	}
}
func TestBuilderOwnershipAndActionBinding(t *testing.T) {
	turn, err := DecodeBuilderTurn(builderFixtures(t)[1])
	if err != nil {
		t.Fatal(err)
	}
	allow := func(string, string) bool { return true }
	deny := func(string, string) bool { return false }
	if AuthorizeBuilderTurn(turn, deny) == nil || AuthorizeBuilderTurn(turn, nil) == nil {
		t.Fatal("unowned references accepted")
	}
	action := turn.Blocks[0].Actions[0]
	if ValidateBuilderActionRequest(turn, action, allow) != nil {
		t.Fatal("offered action rejected")
	}
	action.Kind = "approve_version"
	if ValidateBuilderActionRequest(turn, action, allow) == nil {
		t.Fatal("action kind substitution")
	}
	action = turn.Blocks[0].Actions[0]
	action.TargetIDs = []string{"foreign-checkpoint"}
	if ValidateBuilderActionRequest(turn, action, allow) == nil {
		t.Fatal("action target substitution")
	}
	action = turn.Blocks[0].Actions[0]
	action.ExpectedSessionRevision++
	if ValidateBuilderActionRequest(turn, action, allow) == nil {
		t.Fatal("stale action accepted")
	}
	wire, err := BuilderTurnToProto(turn)
	if err != nil {
		t.Fatal(err)
	}
	suggestion, err := BuilderSuggestions(wire, allow)
	if err != nil {
		t.Fatal(err)
	}
	if len(suggestion.Blocks[0].Actions) != 0 {
		t.Fatal("model actions retained")
	}
	built, err := NewBuilderTurn(turn.SessionID, turn.SessionRevision, turn.TurnID, turn.Blocks, allow)
	if err != nil {
		t.Fatal(err)
	}
	turn.Blocks[0].Actions[0].Kind = "spend"
	if built.Blocks[0].Actions[0].Kind != "answer" {
		t.Fatal("caller mutated validated snapshot")
	}
}
func TestBuilderEnumScaleRoundTrip(t *testing.T) {
	turn, err := DecodeBuilderTurn(builderFixtures(t)[3])
	if err != nil {
		t.Fatal(err)
	}
	p := turn.Blocks[0].Payload
	p["field"] = "duration"
	p["value"] = "1m"
	p["choices"] = []string{"2w", "1m", "3m", "ongoing"}
	delete(p, "min")
	delete(p, "max")
	delete(p, "step")
	wire, err := BuilderTurnToProto(turn)
	if err != nil {
		t.Fatal(err)
	}
	got, err := BuilderTurnFromProto(wire)
	if err != nil {
		t.Fatal(err)
	}
	if got.Blocks[0].Payload["value"] != "1m" {
		t.Fatal("lost enum scale value")
	}
}
