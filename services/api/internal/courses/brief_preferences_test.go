package courses

import (
	"encoding/json"
	"os"
	"strings"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"google.golang.org/protobuf/proto"
)

const preferencesJSON = `{"brief_schema_version":2,"topic":"Sky","duration":"1m","days_per_week":4,"lesson_length":"5","character_id":null,"lesson_styles":[]}`

func TestBriefPreferencesValidation(t *testing.T) {
	for _, tc := range []struct {
		name, raw string
		valid     bool
	}{
		{"valid", preferencesJSON, true},
		{"legacy", `{"topic":"Sky","lesson_length":"6 minutes"}`, true},
		{"low days", strings.Replace(preferencesJSON, `"days_per_week":4`, `"days_per_week":0`, 1), false},
		{"high days", strings.Replace(preferencesJSON, `"days_per_week":4`, `"days_per_week":8`, 1), false},
		{"duration", strings.Replace(preferencesJSON, `"1m"`, `"1y"`, 1), false},
		{"length", strings.Replace(preferencesJSON, `"5"`, `"6"`, 1), false},
		{"missing character", strings.Replace(preferencesJSON, `"character_id":null,`, ``, 1), false},
		{"invalid character", strings.Replace(preferencesJSON, `null`, `"invalid"`, 1), false},
		{"empty character", strings.Replace(preferencesJSON, `null`, `""`, 1), false},
		{"unknown style", strings.Replace(preferencesJSON, `[]`, `["other"]`, 1), false},
		{"duplicate style", strings.Replace(preferencesJSON, `[]`, `["quiz","quiz"]`, 1), false},
		{"null styles", strings.Replace(preferencesJSON, `[]`, `null`, 1), false},
		{"missing styles", strings.Replace(preferencesJSON, `,"lesson_styles":[]`, ``, 1), false},
		{"unknown schema", strings.Replace(preferencesJSON, `version":2`, `version":3`, 1), false},
		{"unversioned preferences", strings.Replace(preferencesJSON, `"brief_schema_version":2,`, ``, 1), false},
		{"unknown field", strings.Replace(preferencesJSON, `"topic"`, `"typo"`, 1), false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var b Brief
			err := json.Unmarshal([]byte(tc.raw), &b)
			if err == nil {
				err = b.Validate(true)
			}
			if (err == nil) != tc.valid {
				t.Fatalf("valid=%v err=%v", tc.valid, err)
			}
		})
	}
	for _, duration := range []string{"2w", "1m", "3m", "ongoing"} {
		for _, length := range []string{"3", "5", "10"} {
			var b Brief
			raw := strings.Replace(strings.Replace(preferencesJSON, `"1m"`, `"`+duration+`"`, 1), `"5"`, `"`+length+`"`, 1)
			if err := json.Unmarshal([]byte(raw), &b); err != nil {
				t.Fatal(err)
			}
			if err := b.Validate(true); err != nil {
				t.Fatal(err)
			}
		}
	}
}

func TestBriefGoldenCanonicalHashes(t *testing.T) {
	raw, err := os.ReadFile("../../../../proto/testdata/course_brief_hashes.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures []struct {
		Name      string
		Brief     Brief
		Canonical string
		Hash      string
	}
	if err = json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	for _, f := range fixtures {
		t.Run(f.Name, func(t *testing.T) {
			canonical, err := json.Marshal(f.Brief)
			if err != nil || string(canonical) != f.Canonical || f.Brief.Hash() != f.Hash {
				t.Fatalf("canonical=%s hash=%s err=%v", canonical, f.Brief.Hash(), err)
			}
			converted := fromProto(f.Brief.proto())
			if err := converted.Validate(false); err != nil || converted.Hash() != f.Hash {
				t.Fatalf("proto changed confirmed hash: %s %v", converted.Hash(), err)
			}
		})
	}
}

func TestBriefPreferencesProtoRoundtrip(t *testing.T) {
	for _, character := range []string{`null`, `"cb020000-0000-4000-8000-000000000002"`} {
		var b Brief
		if err := json.Unmarshal([]byte(strings.Replace(preferencesJSON, `null`, character, 1)), &b); err != nil {
			t.Fatal(err)
		}
		raw, err := proto.Marshal(b.proto())
		if err != nil {
			t.Fatal(err)
		}
		var wire enginev1.CourseBrief
		if err = proto.Unmarshal(raw, &wire); err != nil {
			t.Fatal(err)
		}
		after := fromProto(&wire)
		if err = after.Validate(true); err != nil || after.Hash() != b.Hash() {
			t.Fatalf("preferences lost: %+v %v", after, err)
		}
		wire.CharacterSelection = nil
		if fromProto(&wire).Validate(true) == nil {
			t.Fatal("missing v2 selection became plain narration")
		}
		wire.CharacterSelection = &enginev1.CourseBrief_PlainNarration{PlainNarration: false}
		if fromProto(&wire).Validate(true) == nil {
			t.Fatal("false selection became plain narration")
		}
	}
}
