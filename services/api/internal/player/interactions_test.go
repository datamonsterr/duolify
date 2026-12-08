package player_test

import (
	"encoding/json"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/player"
)

func engineCards() []*enginev1.Interaction {
	ideas := []*enginev1.KeyIdea{{Id: "k1", Text: "light travels straight"}, {Id: "k2", Text: "objects block light"}}
	return []*enginev1.Interaction{
		{Kind: enginev1.InteractionKind_INTERACTION_KIND_GUESS_FIRST, SlideId: "s2", Prompt: "Guess?", Choices: []string{"a", "b", "c"}, AnswerIndex: 2},
		{Kind: enginev1.InteractionKind_INTERACTION_KIND_EXPLAIN_WHY, SlideId: "s2", Prompt: "Why?", KeyIdeas: ideas, ModelAnswer: "Because."},
		{Kind: enginev1.InteractionKind_INTERACTION_KIND_FREE_RECALL, SlideId: "s3", Prompt: "Recall?", KeyIdeas: ideas, ModelAnswer: "All."},
	}
}

func deck() []player.GeneratedSlide {
	var slides []player.GeneratedSlide
	for _, id := range []string{"s1", "s2", "s3"} {
		slides = append(slides, player.GeneratedSlide{ID: id, HTML: `<div id="root">Sky</div>`, DurationMS: 4000, Narration: "The sky."})
	}
	return slides
}

func TestInteractionsWireCheckpointsIntoTheVersionedManifest(t *testing.T) {
	cards := player.UsableInteractions(deck(), player.InteractionsFromEngine(engineCards()))
	if len(cards) != 3 || *cards[0].AnswerIndex != 2 || cards[1].CheckpointID != "interaction-explain_why" {
		t.Fatalf("cards %+v", cards)
	}
	key, docs, err := player.GeneratedObjects("lessons/generated/kr2", deck(), "https://assets.example.test", cards...)
	if err != nil {
		t.Fatal(err)
	}
	var m player.ObjectManifest
	if err = json.Unmarshal(docs[key], &m); err != nil {
		t.Fatal(err)
	}
	got := m.Slides[1].Checkpoints
	if len(got) != 2 || got[0] != (player.Checkpoint{ID: "interaction-guess_first", AtMS: 0}) || got[1] != (player.Checkpoint{ID: "interaction-explain_why", AtMS: 4000}) {
		t.Fatalf("slide 2 checkpoints %+v", got)
	}
	if c := m.Slides[2].Checkpoints; len(c) != 1 || c[0].AtMS != 4000 || len(m.Interactions) != 3 {
		t.Fatalf("free recall wiring %+v %d", c, len(m.Interactions))
	}
	if err = player.ValidateManifest(m, "https://assets.example.test"); err != nil {
		t.Fatal(err)
	}
}

func TestInvalidInteractionsNeverBlockTheLesson(t *testing.T) {
	for name, mutate := range map[string]func([]*enginev1.Interaction){
		"unknown slide":   func(c []*enginev1.Interaction) { c[0].SlideId = "s9" },
		"two choices":     func(c []*enginev1.Interaction) { c[0].Choices = c[0].Choices[:2] },
		"answer out":      func(c []*enginev1.Interaction) { c[0].AnswerIndex = 3 },
		"markup":          func(c []*enginev1.Interaction) { c[1].ModelAnswer = "<b>x</b>" },
		"one idea":        func(c []*enginev1.Interaction) { c[1].KeyIdeas = c[1].KeyIdeas[:1] },
		"duplicate idea":  func(c []*enginev1.Interaction) { c[2].KeyIdeas[1].Id = "k1" },
		"bad idea id":     func(c []*enginev1.Interaction) { c[2].KeyIdeas[0].Id = "k 1" },
		"duplicate kind":  func(c []*enginev1.Interaction) { c[2].Kind = enginev1.InteractionKind_INTERACTION_KIND_EXPLAIN_WHY },
		"empty prompt":    func(c []*enginev1.Interaction) { c[2].Prompt = " " },
		"no model answer": func(c []*enginev1.Interaction) { c[1].ModelAnswer = "" },
		"control char":    func(c []*enginev1.Interaction) { c[0].Prompt = "a\x07b" },
	} {
		cards := engineCards()
		mutate(cards)
		if got := player.UsableInteractions(deck(), player.InteractionsFromEngine(cards)); got != nil {
			t.Fatalf("%s: accepted %+v", name, got)
		}
	}
	// The deck itself still publishes without cards.
	if _, _, err := player.GeneratedObjects("lessons/generated/kr2", deck(), "https://assets.example.test"); err != nil {
		t.Fatal(err)
	}
}
