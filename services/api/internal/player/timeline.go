package player

import (
	"encoding/json"
	"strings"
)

// MotionStep is the versioned JSON representation shared by storage and playback.
type MotionStep struct {
	At     json.RawMessage `json:"at"`
	Target string          `json:"target"`
	Effect string          `json:"effect"`
	Dur    uint32          `json:"dur"`
}

// ValidateTimeline checks the timing and effect fields of a Slide manifest.
func ValidateTimeline(steps []MotionStep, duration int, narration string) error {
	if len(steps) > 24 {
		return errInvalid
	}
	words := len(strings.Fields(narration))
	for _, step := range steps {
		if step.Target == "" || step.Dur < 100 || step.Dur > 4000 {
			return errInvalid
		}
		switch step.Effect {
		case "reveal", "fade_out", "slide_in", "highlight", "underline", "draw", "pulse", "count_up", "typewriter", "move_to", "dim_others":
		default:
			return errInvalid
		}
		var ms *uint32
		if json.Unmarshal(step.At, &ms) == nil && ms != nil && duration >= 0 && uint64(*ms) <= uint64(duration) {
			continue
		}
		var cue map[string]*uint32
		if json.Unmarshal(step.At, &cue) != nil || len(cue) != 1 || cue["cue"] == nil || uint64(*cue["cue"]) >= uint64(words) {
			return errInvalid
		}
	}
	return nil
}
