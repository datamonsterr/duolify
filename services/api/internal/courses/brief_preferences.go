package courses

import (
	"bytes"
	"encoding/json"
	"fmt"
	"slices"

	"github.com/jackc/pgx/v5/pgtype"
)

// legacyBrief freezes the original ordered nine-field serialization, including
// empty strings and encoding/json's HTML escaping. Never add fields here.
type legacyBrief struct {
	Topic             string `json:"topic"`
	Goal              string `json:"goal"`
	IncludeTopics     string `json:"include_topics"`
	SkipTopics        string `json:"skip_topics"`
	Level             string `json:"level"`
	Maths             string `json:"maths"`
	ViewingConditions string `json:"viewing_conditions"`
	LessonLength      string `json:"lesson_length"`
	Language          string `json:"language"`
}

func (b Brief) schemaVersion() uint32 {
	if b.BriefSchemaVersion == 0 {
		return 1
	}
	return b.BriefSchemaVersion
}

// MarshalJSON is also the canonical hash input. v1 never acquires v2 defaults.
func (b Brief) MarshalJSON() ([]byte, error) {
	legacy := legacyBrief{b.Topic, b.Goal, b.IncludeTopics, b.SkipTopics, b.Level, b.Maths, b.ViewingConditions, b.LessonLength, b.Language}
	if b.schemaVersion() == 1 {
		return json.Marshal(legacy)
	}
	styles := append([]string{}, b.LessonStyles...)
	slices.Sort(styles)
	styles = slices.Compact(styles)
	return json.Marshal(struct {
		Version uint32 `json:"brief_schema_version"`
		legacyBrief
		Duration     string   `json:"duration"`
		DaysPerWeek  uint32   `json:"days_per_week"`
		CharacterID  *string  `json:"character_id"`
		LessonStyles []string `json:"lesson_styles"`
	}{b.BriefSchemaVersion, legacy, b.Duration, b.DaysPerWeek, b.CharacterID, styles})
}

// UnmarshalJSON retains missing-vs-null Character presence and rejects typos just
// as the enclosing HTTP decoder does. No strings are normalized during reading.
func (b *Brief) UnmarshalJSON(raw []byte) error {
	type plain Brief
	var decoded plain
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&decoded); err != nil {
		return err
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		return err
	}
	_, characterPresent := fields["character_id"]
	decoded.characterIDMissing = !characterPresent
	for _, field := range []string{"duration", "days_per_week", "character_id", "lesson_styles"} {
		if _, ok := fields[field]; ok {
			decoded.preferencesPresent = true
		}
	}
	*b = Brief(decoded)
	return nil
}

func (b Brief) validatePreferences() error {
	if b.schemaVersion() == 1 {
		if b.preferencesPresent || b.Duration != "" || b.DaysPerWeek != 0 || b.CharacterID != nil || b.LessonStyles != nil {
			return fmt.Errorf("preferences require brief schema v2")
		}
		return nil
	}
	if b.BriefSchemaVersion != 2 {
		return fmt.Errorf("unsupported brief schema")
	}
	if !slices.Contains([]string{"2w", "1m", "3m", "ongoing"}, b.Duration) || b.DaysPerWeek < 1 || b.DaysPerWeek > 7 {
		return fmt.Errorf("invalid brief schedule")
	}
	if !slices.Contains([]string{"3", "5", "10"}, b.LessonLength) {
		return fmt.Errorf("invalid lesson length")
	}
	if b.characterIDMissing {
		return fmt.Errorf("character selection required")
	}
	if b.CharacterID != nil {
		var id pgtype.UUID
		if id.Scan(*b.CharacterID) != nil || !id.Valid {
			return fmt.Errorf("invalid character ID")
		}
	}
	if b.LessonStyles == nil {
		return fmt.Errorf("lesson styles array required")
	}
	seen := map[string]bool{}
	for _, style := range b.LessonStyles {
		if seen[style] || !slices.Contains([]string{"stories", "quiz", "hands", "visual"}, style) {
			return fmt.Errorf("invalid lesson style")
		}
		seen[style] = true
	}
	return nil
}
