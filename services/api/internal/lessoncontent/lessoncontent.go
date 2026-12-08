// Package lessoncontent validates generated Motion HTML lessons. It sits below both the gated
// lesson pipeline and the course builder preview so each applies the same acceptance rules.
package lessoncontent

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"github.com/datamonsterr/duolify/services/api/internal/player"
	"golang.org/x/net/html"
	"golang.org/x/net/html/atom"
)

// Regions projects a generated Slide's regions into the Slide manifest shape.
func Regions(slide *enginev1.Slide) []player.Region {
	if len(slide.GetRegions()) == 0 {
		return nil
	}
	out := make([]player.Region, 0, len(slide.Regions))
	for _, r := range slide.Regions {
		region := player.Region{ID: r.GetRegionId(), Role: strings.ToLower(strings.TrimPrefix(r.GetRole().String(), "REGION_ROLE_")), Description: r.GetDescription()}
		if b := r.GetBox(); b != nil {
			region.Box = player.RegionBox{X: b.X, Y: b.Y, W: b.W, H: b.H}
		}
		if w := r.GetWindow(); w != nil {
			region.Window = &player.RegionWindow{StartMS: int(w.StartMs), EndMS: int(w.EndMs)}
		}
		out = append(out, region)
	}
	return out
}

// Timeline projects a generated Slide's motion timeline into the Slide manifest shape.
func Timeline(slide *enginev1.Slide) []player.MotionStep {
	var steps []player.MotionStep
	for _, step := range slide.GetTimeline() {
		var at json.RawMessage
		switch timing := step.GetAt().(type) {
		case *enginev1.MotionStep_AtMs:
			at = json.RawMessage(fmt.Sprintf("%d", timing.AtMs))
		case *enginev1.MotionStep_CueWordIndex:
			at = json.RawMessage(fmt.Sprintf(`{"cue":%d}`, timing.CueWordIndex))
		}
		steps = append(steps, player.MotionStep{At: at, Target: step.GetTarget(), Effect: strings.ToLower(strings.TrimPrefix(step.GetEffect().String(), "MOTION_EFFECT_")), Dur: step.GetDur()})
	}
	return steps
}

// Validate ensures slides and test questions conform to contract and Motion HTML constraints.
func Validate(lesson *enginev1.Lesson) error {
	if lesson == nil {
		return errors.New("lesson is nil")
	}
	if len(lesson.Slides) == 0 {
		return errors.New("lesson has no slides")
	}
	taughtTopics := make(map[string]bool)
	for i, slide := range lesson.Slides {
		if slide == nil {
			return fmt.Errorf("slide %d is nil", i)
		}
		if slide.SlideId == "" {
			return fmt.Errorf("slide %d has empty slide_id", i)
		}
		if slide.DurationMs <= 0 {
			return fmt.Errorf("slide %d has non-positive duration_ms: %d", i, slide.DurationMs)
		}
		if strings.TrimSpace(slide.Narration) == "" {
			return fmt.Errorf("slide %d has empty narration", i)
		}
		if !validSlideRoot(slide.Html) {
			return fmt.Errorf("slide %d HTML missing root div element", i)
		}
		if strings.Contains(strings.ToLower(slide.Html), "<script") {
			return fmt.Errorf("slide %d HTML contains forbidden script element", i)
		}
		if len(slide.TopicIds) == 0 {
			return fmt.Errorf("slide %d has no taught topic_ids", i)
		}
		// Regions are re-validated at the trust boundary: invalid ones fail the job before
		// settlement, so the reservation is released and nothing is published.
		if player.ValidateRegions(Regions(slide), int(slide.DurationMs)) != nil {
			return fmt.Errorf("slide %d has invalid regions", i)
		}
		if player.ValidateTimeline(Timeline(slide), int(slide.DurationMs), slide.Narration) != nil {
			return fmt.Errorf("slide %d has invalid timeline", i)
		}
		for _, t := range slide.TopicIds {
			if strings.TrimSpace(t) != "" {
				taughtTopics[t] = true
			}
		}
	}
	if len(lesson.Test) == 0 {
		return errors.New("lesson test has no questions")
	}
	questionsByTopic := make(map[string]*enginev1.Question)
	for i, q := range lesson.Test {
		if q == nil {
			return fmt.Errorf("question %d is nil", i)
		}
		if q.QuestionId == "" {
			return fmt.Errorf("question %d has empty question_id", i)
		}
		if strings.TrimSpace(q.TopicId) == "" {
			return fmt.Errorf("question %d has empty topic_id", i)
		}
		if !taughtTopics[q.TopicId] {
			return fmt.Errorf("question %d topic_id %q is not taught by any slide", i, q.TopicId)
		}
		if strings.TrimSpace(q.Prompt) == "" {
			return fmt.Errorf("question %d has empty prompt", i)
		}
		if len(q.Choices) < 2 {
			return fmt.Errorf("question %d has fewer than 2 choices", i)
		}
		uniqueChoices := make(map[string]bool)
		for j, c := range q.Choices {
			trimmed := strings.TrimSpace(c)
			if trimmed == "" {
				return fmt.Errorf("question %d choice %d is empty", i, j)
			}
			norm := strings.ToLower(trimmed)
			if uniqueChoices[norm] {
				return fmt.Errorf("question %d choice %d is a duplicate: %q", i, j, c)
			}
			uniqueChoices[norm] = true
		}
		if int(q.AnswerIndex) >= len(q.Choices) {
			return fmt.Errorf("question %d answer_index %d out of bounds (choices count: %d)", i, q.AnswerIndex, len(q.Choices))
		}
		if strings.TrimSpace(q.Explanation) == "" {
			return fmt.Errorf("question %d has empty explanation", i)
		}
		if questionsByTopic[q.TopicId] != nil {
			return fmt.Errorf("question %d duplicates topic_id %q", i, q.TopicId)
		}
		questionsByTopic[q.TopicId] = q
	}

	// Validate variant pool if present
	for _, pool := range lesson.VariantPool {
		if pool == nil {
			continue
		}
		if !taughtTopics[pool.TopicId] {
			return fmt.Errorf("variant pool topic %q is not taught by any slide", pool.TopicId)
		}
		sourceQ := questionsByTopic[pool.TopicId]
		if sourceQ == nil {
			return fmt.Errorf("variant pool topic %q has no source question in test", pool.TopicId)
		}
		seenVariantPrompts := make(map[string]bool)
		for vi, v := range pool.Variants {
			if v == nil {
				return fmt.Errorf("variant %d for topic %q is nil", vi, pool.TopicId)
			}
			if strings.TrimSpace(v.Prompt) == "" {
				return fmt.Errorf("variant %d for topic %q has empty prompt", vi, pool.TopicId)
			}
			if strings.EqualFold(strings.TrimSpace(v.Prompt), strings.TrimSpace(sourceQ.Prompt)) {
				return fmt.Errorf("variant %d for topic %q prompt must differ from source question", vi, pool.TopicId)
			}
			normPrompt := strings.ToLower(strings.TrimSpace(v.Prompt))
			if seenVariantPrompts[normPrompt] {
				return fmt.Errorf("variant %d for topic %q prompt duplicate of earlier variant", vi, pool.TopicId)
			}
			seenVariantPrompts[normPrompt] = true

			if len(v.Choices) < 2 {
				return fmt.Errorf("variant %d for topic %q has fewer than 2 choices", vi, pool.TopicId)
			}
			vChoices := make(map[string]bool)
			for j, c := range v.Choices {
				trimmed := strings.TrimSpace(c)
				if trimmed == "" {
					return fmt.Errorf("variant %d choice %d is empty", vi, j)
				}
				norm := strings.ToLower(trimmed)
				if vChoices[norm] {
					return fmt.Errorf("variant %d choice %d duplicate: %q", vi, j, c)
				}
				vChoices[norm] = true
			}
			if int(v.AnswerIndex) >= len(v.Choices) {
				return fmt.Errorf("variant %d answer_index out of bounds", vi)
			}
			if strings.TrimSpace(v.Explanation) == "" {
				return fmt.Errorf("variant %d explanation is empty", vi)
			}
		}
	}
	return nil
}

// RequireRetryPools rejects a lesson whose test has a topic without at least one retry variant.
func RequireRetryPools(lesson *enginev1.Lesson) error {
	available := map[string]bool{}
	for _, pool := range lesson.GetVariantPool() {
		if pool != nil && len(pool.Variants) > 0 {
			available[pool.TopicId] = true
		}
	}
	for _, question := range lesson.GetTest() {
		if !available[question.GetTopicId()] {
			return errors.New("validated retry pool required")
		}
	}
	return nil
}

// validSlideRoot checks the body fragment the player receives. The engine puts its
// region stylesheet before the slide root (older slides carry it after).
func validSlideRoot(document string) bool {
	context := &html.Node{Type: html.ElementNode, Data: "body", DataAtom: atom.Body}
	nodes, err := html.ParseFragment(strings.NewReader(document), context)
	if err != nil {
		return false
	}
	foundRoot, foundStyle := false, false
	for _, node := range nodes {
		switch node.Type {
		case html.CommentNode:
			continue
		case html.TextNode:
			if strings.TrimSpace(node.Data) != "" {
				return false
			}
		case html.ElementNode:
			if !foundRoot && node.Data == "div" {
				for _, attr := range node.Attr {
					if attr.Key == "id" && attr.Val == "root" {
						foundRoot = true
						break
					}
				}
				if !foundRoot {
					return false
				}
			} else if !foundStyle && node.Data == "style" {
				marked := false
				for _, attr := range node.Attr {
					if attr.Key == "data-duolify-regions" {
						marked = true
					}
				}
				if !marked {
					return false
				}
				foundStyle = true
			} else {
				return false
			}
		default:
			return false
		}
	}
	return foundRoot
}
