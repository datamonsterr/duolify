package courses

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestBuilderSessionTranscriptIsAppendOnly(t *testing.T) {
	head := BuilderSession{SchemaVersion: 1, SessionID: "session", Revision: 2, State: "guided", Answers: map[string]json.RawMessage{}, CheckpointRevisions: map[string]int32{}, Turns: []BuilderTurn{{TurnID: "original"}}}
	next := head
	next.Turns = []BuilderTurn{}
	if validateBuilderSessionUpdate(head, next) == nil {
		t.Fatal("removed transcript")
	}
	next.Turns = []BuilderTurn{{TurnID: "replacement"}}
	if validateBuilderSessionUpdate(head, next) == nil {
		t.Fatal("rewrote transcript")
	}
	next = head
	next.SchemaVersion = 2
	if validateBuilderSessionUpdate(head, next) == nil {
		t.Fatal("rewrote schema version")
	}
	next = head
	next.State = "built"
	if validateBuilderSessionUpdate(head, next) == nil {
		t.Fatal("skipped lifecycle guards")
	}
}

func TestBuilderAnswersStoreValuesNotArtifacts(t *testing.T) {
	for _, raw := range []string{`{"html":"<html>"}`, `{"outline":[1]}`, `[1]`, `"` + strings.Repeat("x", 8192) + `"`} {
		if validBuilderAnswer(json.RawMessage(raw)) {
			t.Fatalf("accepted artifact or oversized answer: %.30s", raw)
		}
	}
	for _, raw := range []string{`null`, `"Stars"`, `["visual","quiz"]`, `7`, `true`} {
		if !validBuilderAnswer(json.RawMessage(raw)) {
			t.Fatal("rejected answer", raw)
		}
	}
}
