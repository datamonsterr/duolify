package courses

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
)

func confirmedAnswers(t *testing.T, duration string, days int, include, skip string) (map[string]json.RawMessage, map[string]int32) {
	t.Helper()
	values := map[string]any{"brief_confirmed": true, "topic": "Astronomy", "goal": "Read the night sky", "include_topics": include, "skip_topics": skip, "level": "beginner", "maths": "light", "viewing_conditions": "balcony", "lesson_length": 5, "language": "English", "duration": duration, "days_per_week": days, "character_id": nil, "lesson_styles": []string{"stories"}}
	answers, revisions := map[string]json.RawMessage{}, map[string]int32{}
	for k, v := range values {
		raw, err := json.Marshal(v)
		if err != nil {
			t.Fatal(err)
		}
		answers[k], revisions[k] = raw, 1
	}
	return answers, revisions
}

// samplePlan builds a valid plan for a brief: the shape a well-behaved Engine returns.
func samplePlan(b Brief, names ...string) ([]PlanUnit, []string) {
	lessons, focus, _, _ := planScope(b)
	if len(names) == 0 {
		names = focus
	}
	for len(names) < (lessons+19)/20 || len(names) == 0 {
		names = append(names, fmt.Sprintf("Part %d", len(names)+1))
	}
	units := make([]PlanUnit, len(names))
	for i, name := range names {
		size := lessons / len(names)
		if i < lessons%len(names) {
			size++
		}
		units[i] = PlanUnit{ID: fmt.Sprintf("unit-%d", i+1), Title: name}
		for j := 1; j <= size; j++ {
			units[i].Lessons = append(units[i].Lessons, PlanLesson{ID: fmt.Sprintf("lesson-%d-%d", i+1, j), Title: fmt.Sprintf("%s %d", name, j), Goal: fmt.Sprintf("Practise step %d of %s.", j, name)})
		}
	}
	return units, []string{fmt.Sprintf("%d lessons fit your schedule.", lessons)}
}

func TestScheduleEstimateBoundaries(t *testing.T) {
	raw, err := os.ReadFile("testdata/schedule_estimate.json")
	if err != nil {
		t.Fatal(err)
	}
	var table struct {
		PolicyVersion int `json:"policy_version"`
		Rows          []struct {
			Duration    string `json:"duration"`
			DaysPerWeek int    `json:"days_per_week"`
			Weeks       int    `json:"weeks"`
			Lessons     int    `json:"lessons"`
		} `json:"rows"`
	}
	if err = json.Unmarshal(raw, &table); err != nil || table.PolicyVersion != EstimatePolicyVersion || len(table.Rows) != 28 {
		t.Fatal("estimate table", err, table.PolicyVersion, len(table.Rows))
	}
	for _, row := range table.Rows {
		weeks, ok := PlanningWeeks(row.Duration)
		lessons, estimated := EstimateLessons(row.Duration, row.DaysPerWeek)
		if !ok || !estimated || weeks != row.Weeks || lessons != row.Lessons || lessons > maxPlanLessons {
			t.Fatalf("%s/%d: got %d/%d want %d/%d", row.Duration, row.DaysPerWeek, weeks, lessons, row.Weeks, row.Lessons)
		}
	}
	for _, c := range []struct {
		duration string
		days     int
	}{{"1m", 0}, {"1m", 8}, {"1y", 3}, {"", 3}} {
		if _, ok := EstimateLessons(c.duration, c.days); ok {
			t.Fatalf("accepted %+v", c)
		}
	}
}

func TestBriefFromAnswersRequiresConfirmedV2(t *testing.T) {
	answers, revisions := confirmedAnswers(t, "1m", 4, "Planets, Stars", "Astrology")
	b, revision, err := briefFromAnswers(answers, revisions)
	if err != nil || revision != 1 || b.Duration != "1m" || b.DaysPerWeek != 4 || b.BriefSchemaVersion != 2 || b.LessonLength != "5" || b.CharacterID != nil || b.characterIDMissing {
		t.Fatalf("%+v %v", b, err)
	}
	for name, mutate := range map[string]func(map[string]json.RawMessage, map[string]int32){
		"unconfirmed": func(a map[string]json.RawMessage, _ map[string]int32) {
			a["brief_confirmed"] = json.RawMessage(`false`)
		},
		"no revision":     func(_ map[string]json.RawMessage, r map[string]int32) { delete(r, "brief_confirmed") },
		"no character":    func(a map[string]json.RawMessage, _ map[string]int32) { delete(a, "character_id") },
		"bad duration":    func(a map[string]json.RawMessage, _ map[string]int32) { a["duration"] = json.RawMessage(`"1y"`) },
		"zero days":       func(a map[string]json.RawMessage, _ map[string]int32) { a["days_per_week"] = json.RawMessage(`0`) },
		"eight days":      func(a map[string]json.RawMessage, _ map[string]int32) { a["days_per_week"] = json.RawMessage(`8`) },
		"fractional days": func(a map[string]json.RawMessage, _ map[string]int32) { a["days_per_week"] = json.RawMessage(`2.5`) },
		"bad length":      func(a map[string]json.RawMessage, _ map[string]int32) { a["lesson_length"] = json.RawMessage(`7`) },
		"no topic":        func(a map[string]json.RawMessage, _ map[string]int32) { a["topic"] = json.RawMessage(`""`) },
	} {
		a, r := confirmedAnswers(t, "1m", 4, "", "")
		mutate(a, r)
		if _, _, err := briefFromAnswers(a, r); err == nil {
			t.Fatalf("%s accepted", name)
		}
	}
}

func TestPlanPreservesFocusAndExclusions(t *testing.T) {
	answers, revisions := confirmedAnswers(t, "1m", 4, "Planets, Moon phases, Stars", "Astrology; Telescopes")
	b, _, err := briefFromAnswers(answers, revisions)
	if err != nil {
		t.Fatal(err)
	}
	lessons, focus, excluded, err := planScope(b)
	if err != nil || lessons != 14 || len(focus) != 3 || len(excluded) != 2 {
		t.Fatal(lessons, focus, excluded, err)
	}
	units, rationale := samplePlan(b)
	if err = validateBuilderPlan(b, units, rationale); err != nil {
		t.Fatal(err)
	}
	mutations := map[string]func([]PlanUnit, []string) ([]PlanUnit, []string){
		"excluded in goal": func(u []PlanUnit, r []string) ([]PlanUnit, []string) {
			u[1].Lessons[0].Goal = "Use telescopes to find Jupiter."
			return u, r
		},
		"excluded in bullet": func(u []PlanUnit, r []string) ([]PlanUnit, []string) { return u, append(r, "No astrology here.") },
		"focus missing":      func(u []PlanUnit, r []string) ([]PlanUnit, []string) { u[0].Title = "Something else"; return u, r },
		"one lesson short":   func(u []PlanUnit, r []string) ([]PlanUnit, []string) { u[0].Lessons = u[0].Lessons[1:]; return u, r },
		"duplicate id": func(u []PlanUnit, r []string) ([]PlanUnit, []string) {
			u[1].Lessons[0].ID = u[0].Lessons[0].ID
			return u, r
		},
		"invalid id": func(u []PlanUnit, r []string) ([]PlanUnit, []string) { u[0].ID = "unit 1"; return u, r },
		"empty goal": func(u []PlanUnit, r []string) ([]PlanUnit, []string) { u[0].Lessons[0].Goal = " "; return u, r },
		"long title": func(u []PlanUnit, r []string) ([]PlanUnit, []string) {
			u[0].Title = "Planets " + strings.Repeat("x", 130)
			return u, r
		},
		"no rationale": func(u []PlanUnit, _ []string) ([]PlanUnit, []string) { return u, nil },
		"four bullets": func(u []PlanUnit, _ []string) ([]PlanUnit, []string) { return u, []string{"a", "b", "c", "d"} },
	}
	for name, mutate := range mutations {
		u, r := samplePlan(b)
		u, r = mutate(u, r)
		if validateBuilderPlan(b, u, r) == nil {
			t.Fatalf("%s accepted", name)
		}
	}
	// Whole words only: a longer word that merely contains an excluded term is allowed.
	u, r := samplePlan(b)
	u[1].Lessons[0].Goal = "Telescopic views are not needed."
	if err = validateBuilderPlan(b, u, r); err != nil {
		t.Fatal(err)
	}
	// Exclusion wins over a conflicting focus topic.
	answers, revisions = confirmedAnswers(t, "2w", 2, "Planets, Stars", "stars")
	b, _, _ = briefFromAnswers(answers, revisions)
	if _, focus, _, _ = planScope(b); len(focus) != 1 || focus[0] != "Planets" {
		t.Fatal(focus)
	}
}

func TestOngoingPlanIsBounded(t *testing.T) {
	answers, revisions := confirmedAnswers(t, "ongoing", 7, "", "")
	b, _, err := briefFromAnswers(answers, revisions)
	if err != nil {
		t.Fatal(err)
	}
	if lessons, _, _, _ := planScope(b); lessons != 50 {
		t.Fatal(lessons)
	}
	units, rationale := samplePlan(b)
	if err = validateBuilderPlan(b, units, rationale); err != nil {
		t.Fatal(err)
	}
	units[0].Lessons = append(units[0].Lessons, PlanLesson{ID: "extra", Title: "More", Goal: "More"})
	if validateBuilderPlan(b, units, rationale) == nil {
		t.Fatal("open-ended plan accepted")
	}
	answers, revisions = confirmedAnswers(t, "3m", 7, "A, B, C, D, E, F, G, H, I, J", "")
	b, _, _ = briefFromAnswers(answers, revisions)
	units, rationale = samplePlan(b)
	if len(units) > maxPlanUnits || validateBuilderPlan(b, units, rationale) != nil {
		t.Fatal("largest schedule rejected", len(units))
	}
	// Eleven units are never valid, even with the right Lesson total.
	many := make([]PlanUnit, 11)
	for i := range many {
		many[i] = PlanUnit{ID: fmt.Sprintf("u%d", i), Title: fmt.Sprintf("Unit %d", i)}
	}
	if validateBuilderPlan(b, many, rationale) == nil {
		t.Fatal("eleven units accepted")
	}
}
