package main

import (
	"context"
	"fmt"
	"strings"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

// mockE2EPlanEngine is the offline stand-in for the Engine's PlanCourse (CB05): it plans the
// requested Lesson count over the focus topics and never writes an excluded one. Free-text topic
// splitting mirrors the production planner; the API still validates every answer itself.
type mockE2EPlanEngine struct{}

func (mockE2EPlanEngine) PlanCourse(_ context.Context, r *enginev1.PlanCourseRequest) (*enginev1.PlanCourseResponse, error) {
	var names []string
	for _, topic := range strings.FieldsFunc(r.GetBrief().GetIncludeTopics(), func(c rune) bool { return c == ',' || c == ';' || c == '\n' }) {
		if topic = strings.Join(strings.Fields(topic), " "); topic != "" {
			names = append(names, topic)
		}
	}
	lessons := int(r.GetLessonCount())
	for len(names) == 0 || len(names) < (lessons+19)/20 {
		names = append(names, fmt.Sprintf("%s part %d", r.GetBrief().GetTopic(), len(names)+1))
	}
	response := &enginev1.PlanCourseResponse{LessonCount: r.GetLessonCount(), Rationale: []string{fmt.Sprintf("%d lessons fit your schedule.", lessons), "Units follow the topics you chose to focus on."}, Attempts: []*enginev1.BriefAttempt{{Provider: "mock", Model: "mock-plan", Succeeded: true}}}
	for i, name := range names {
		size := lessons / len(names)
		if i < lessons%len(names) {
			size++
		}
		unit := &enginev1.Unit{UnitId: fmt.Sprintf("unit-%d", i+1), Title: name}
		for j := 1; j <= size; j++ {
			unit.Lessons = append(unit.Lessons, &enginev1.LessonRef{LessonId: fmt.Sprintf("lesson-%d-%d", i+1, j), Title: fmt.Sprintf("%s %d", name, j), Goal: fmt.Sprintf("Practise step %d of %s.", j, name)})
		}
		response.Units = append(response.Units, unit)
	}
	return response, nil
}
