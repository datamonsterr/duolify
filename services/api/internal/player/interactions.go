package player

import (
	"sort"
	"strings"
	"unicode"
	"unicode/utf8"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

// KR-2 checkpoint interaction cards. The app renders them natively outside the sandboxed Slide
// frame; they never gate the Lesson test or completion.
const (
	InteractionGuessFirst = "guess_first"
	InteractionExplainWhy = "explain_why"
	InteractionFreeRecall = "free_recall"

	interactionCheckpointPrefix = "interaction-"
	maxInteractionPromptRunes   = 300
	maxInteractionIdeaRunes     = 200
	maxInteractionAnswerRunes   = 800
)

// KeyIdea is one rubric idea of a free-text card.
type KeyIdea struct {
	ID   string `json:"id"`
	Text string `json:"text"`
}

// Interaction is one card bound to a Slide checkpoint.
type Interaction struct {
	Kind         string    `json:"kind"`
	SlideID      string    `json:"slide_id"`
	CheckpointID string    `json:"checkpoint_id"`
	Prompt       string    `json:"prompt"`
	Choices      []string  `json:"choices,omitempty"`
	AnswerIndex  *int      `json:"answer_index,omitempty"`
	KeyIdeas     []KeyIdea `json:"key_ideas,omitempty"`
	ModelAnswer  string    `json:"model_answer,omitempty"`
}

// InteractionCheckpoint is the checkpoint id that shows a card of this kind.
func InteractionCheckpoint(kind string) string { return interactionCheckpointPrefix + kind }

// IsInteractionCheckpoint reports whether a checkpoint shows an interaction card.
func IsInteractionCheckpoint(id string) bool {
	return strings.HasPrefix(id, interactionCheckpointPrefix)
}

// InteractionsFromEngine projects Engine Lesson interactions; unknown kinds are dropped.
func InteractionsFromEngine(in []*enginev1.Interaction) []Interaction {
	out := make([]Interaction, 0, len(in))
	for _, it := range in {
		var kind string
		switch it.GetKind() {
		case enginev1.InteractionKind_INTERACTION_KIND_GUESS_FIRST:
			kind = InteractionGuessFirst
		case enginev1.InteractionKind_INTERACTION_KIND_EXPLAIN_WHY:
			kind = InteractionExplainWhy
		case enginev1.InteractionKind_INTERACTION_KIND_FREE_RECALL:
			kind = InteractionFreeRecall
		default:
			continue
		}
		card := Interaction{Kind: kind, SlideID: it.GetSlideId(), CheckpointID: InteractionCheckpoint(kind), Prompt: it.GetPrompt()}
		if kind == InteractionGuessFirst {
			answer := int(it.GetAnswerIndex())
			card.Choices, card.AnswerIndex = append([]string{}, it.GetChoices()...), &answer
		} else {
			for _, idea := range it.GetKeyIdeas() {
				card.KeyIdeas = append(card.KeyIdeas, KeyIdea{ID: idea.GetId(), Text: idea.GetText()})
			}
			card.ModelAnswer = it.GetModelAnswer()
		}
		out = append(out, card)
	}
	return out
}

func plainText(s string, limit int) bool {
	s = strings.TrimSpace(s)
	if s == "" || !utf8.ValidString(s) || utf8.RuneCountInString(s) > limit || strings.ContainsAny(s, "<>") {
		return false
	}
	return !strings.ContainsFunc(s, unicode.IsControl)
}

func validInteractions(list []Interaction, slides []ObjectSlide) bool {
	if len(list) > 3 {
		return false
	}
	durations := make(map[string]int, len(slides))
	for _, s := range slides {
		durations[s.ID] = s.DurationMS
	}
	kinds := map[string]bool{}
	for _, it := range list {
		if kinds[it.Kind] || it.CheckpointID != InteractionCheckpoint(it.Kind) || !plainText(it.Prompt, maxInteractionPromptRunes) {
			return false
		}
		kinds[it.Kind] = true
		if _, ok := durations[it.SlideID]; !ok {
			return false
		}
		switch it.Kind {
		case InteractionGuessFirst:
			if len(it.Choices) < 3 || len(it.Choices) > 4 || it.AnswerIndex == nil || *it.AnswerIndex < 0 || *it.AnswerIndex >= len(it.Choices) || len(it.KeyIdeas) != 0 || it.ModelAnswer != "" {
				return false
			}
			for _, c := range it.Choices {
				if !plainText(c, maxInteractionIdeaRunes) {
					return false
				}
			}
		case InteractionExplainWhy, InteractionFreeRecall:
			lo, hi := 2, 3
			if it.Kind == InteractionFreeRecall {
				hi = 4
			}
			if len(it.KeyIdeas) < lo || len(it.KeyIdeas) > hi || len(it.Choices) != 0 || it.AnswerIndex != nil || !plainText(it.ModelAnswer, maxInteractionAnswerRunes) {
				return false
			}
			ids := map[string]bool{}
			for _, idea := range it.KeyIdeas {
				if !identifier.MatchString(idea.ID) || ids[idea.ID] || !plainText(idea.Text, maxInteractionIdeaRunes) {
					return false
				}
				ids[idea.ID] = true
			}
		default:
			return false
		}
	}
	return true
}

// wireInteractions adds each card's checkpoint to its Slide: Guess first at the start of the Slide,
// the free-text cards at its end.
func wireInteractions(m *ObjectManifest, list []Interaction) {
	for i := range m.Slides {
		s := &m.Slides[i]
		for _, it := range list {
			if it.SlideID != s.ID {
				continue
			}
			at := s.DurationMS
			if it.Kind == InteractionGuessFirst {
				at = 0
			}
			s.Checkpoints = append(s.Checkpoints, Checkpoint{ID: it.CheckpointID, AtMS: at})
		}
		sort.SliceStable(s.Checkpoints, func(a, b int) bool { return s.Checkpoints[a].AtMS < s.Checkpoints[b].AtMS })
	}
	m.Interactions = list
}

// withoutInteractions hides cards and their checkpoints while the `interaction_cards` flag is off.
func withoutInteractions(checkpoints []Checkpoint) []Checkpoint {
	out := make([]Checkpoint, 0, len(checkpoints))
	for _, c := range checkpoints {
		if !IsInteractionCheckpoint(c.ID) {
			out = append(out, c)
		}
	}
	return out
}

// UsableInteractions keeps Engine cards only when they are all valid for this deck: cards are
// optional, so a bad card never blocks the Lesson.
func UsableInteractions(slides []GeneratedSlide, list []Interaction) []Interaction {
	deck := make([]ObjectSlide, 0, len(slides))
	for _, s := range slides {
		deck = append(deck, ObjectSlide{ID: s.ID, DurationMS: s.DurationMS})
	}
	if len(list) == 0 || !validInteractions(list, deck) {
		return nil
	}
	return list
}

// WithInteractions returns a copy of the manifest with the cards and their checkpoints wired in
// (disposable fixtures only; production wiring happens in PublishGenerated).
func WithInteractions(m ObjectManifest, list []Interaction) ObjectManifest {
	m.Slides = append([]ObjectSlide(nil), m.Slides...)
	for i := range m.Slides {
		m.Slides[i].Checkpoints = append([]Checkpoint(nil), m.Slides[i].Checkpoints...)
	}
	wireInteractions(&m, list)
	return m
}
