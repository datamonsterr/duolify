package main

import (
	"context"
	"errors"
	"strings"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
	"google.golang.org/protobuf/proto"
)

// ReviseLesson is the offline stand-in for the Engine's ReviseLesson (CB13): deterministic, one
// visible change per chip, no provider call. A voice-only request rewrites narration wording only.
func (fixtureLessonEngine) ReviseLesson(_ context.Context, r *enginev1.ReviseLessonRequest) (*enginev1.Lesson, []*enginev1.Usage, error) {
	if strings.Contains(r.GetLesson().GetGoal(), failingLessonMarker) {
		return nil, nil, errors.New("all providers failed")
	}
	next, ok := proto.Clone(r.GetBase()).(*enginev1.Lesson)
	if !ok || next == nil || len(next.Slides) == 0 {
		return nil, nil, errors.New("base lesson missing")
	}
	// The retry pool stays server-side, so the revision writes its own complete pool.
	next.VariantPool = []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
		{QuestionId: "gv1", TopicId: "eclipse", VariantOf: "gq1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
	}}}
	for _, chip := range r.GetChips() {
		switch chip {
		case "short":
			next.Slides[0].Narration = "Shadows."
		case "ex":
			next.Slides = append(next.Slides, &enginev1.Slide{SlideId: "g-ex", Html: `<div id="root"><h1>Example</h1><p>A solar eclipse.</p></div>`, DurationMs: 3000, Narration: "For example, a solar eclipse.", TopicIds: []string{"eclipse"}})
		case "simple":
			next.Slides[0].Narration = "Shadows line up. Simple."
		case "voice":
			next.Slides[0].Narration = "Here is a warm look: shadows line up."
		case "quiz":
			next.Test = append(next.Test, &enginev1.Question{QuestionId: "gq2", TopicId: "eclipse", Prompt: "What is needed?", Choices: []string{"Alignment", "Rain"}, AnswerIndex: 0, Explanation: "Bodies align."})
			next.VariantPool[0].Variants = append(next.VariantPool[0].Variants, &enginev1.Question{QuestionId: "gv2", TopicId: "eclipse", VariantOf: "gq2", Prompt: "Eclipses need?", Choices: []string{"Alignment", "Rain"}, AnswerIndex: 0, Explanation: "Bodies align."})
		}
	}
	if len(r.GetChips()) == 0 {
		next.Slides[0].Narration = "Updated: " + r.GetFeedback()
	}
	return next, []*enginev1.Usage{{Provider: "mock", Model: "claude-sonnet-5-5", Attempt: 1, Delivered: true, InputTokens: 600, OutputTokens: 250, LatencyMs: 40, Component: "content"}}, nil
}
