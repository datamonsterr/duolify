package player

import "testing"

func TestFlagOffHidesOnlyInteractionCheckpoints(t *testing.T) {
	got := withoutInteractions([]Checkpoint{{ID: "interaction-guess_first", AtMS: 0}, {ID: "explanation", AtMS: 1500}, {ID: "interaction-free_recall", AtMS: 3000}})
	if len(got) != 1 || got[0].ID != "explanation" {
		t.Fatalf("checkpoints %+v", got)
	}
}
