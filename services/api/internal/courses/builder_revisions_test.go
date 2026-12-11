package courses

import (
	"strings"
	"testing"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

func revisionSlide(id, html, narration string) *enginev1.Slide {
	return &enginev1.Slide{SlideId: id, Html: `<div id="root">` + html + `</div>`, DurationMs: 3000, Narration: narration, TopicIds: []string{"eclipse"}}
}

func revisionLesson(slides ...*enginev1.Slide) *enginev1.Lesson {
	return &enginev1.Lesson{
		Slides: slides,
		Test:   []*enginev1.Question{{QuestionId: "q1", TopicId: "eclipse", Prompt: "What lines up?", Choices: []string{"Shadows", "Clouds"}, AnswerIndex: 0, Explanation: "Shadows line up."}},
		VariantPool: []*enginev1.TopicVariants{{TopicId: "eclipse", Variants: []*enginev1.Question{
			{QuestionId: "v1", TopicId: "eclipse", VariantOf: "q1", Prompt: "Alignment of?", Choices: []string{"Shadows", "Wind"}, AnswerIndex: 0, Explanation: "Shadows line up."},
		}}},
	}
}

// A revision is publishable only as a complete Lesson with its required test and retry pool.
func TestRevisionPreservesRequiredTest(t *testing.T) {
	base := revisionLesson(revisionSlide("s1", "One", "Shadows line up."), revisionSlide("s2", "Two", "The moon crosses."))
	good := revisionLesson(revisionSlide("s1", "One", "Shadows align."))
	if err := validateRevisedLesson(base, good, []string{"short"}, ""); err != nil {
		t.Fatalf("valid revision refused: %v", err)
	}
	noTest := revisionLesson(revisionSlide("s1", "One", "Shadows align."))
	noTest.Test = nil
	noPool := revisionLesson(revisionSlide("s1", "One", "Shadows align."))
	noPool.VariantPool = nil
	script := revisionLesson(revisionSlide("s1", "One<script>x()</script>", "Shadows align."))
	for name, bad := range map[string]*enginev1.Lesson{"missing test": noTest, "missing retry pool": noPool, "script": script, "unchanged": base} {
		if err := validateRevisedLesson(base, bad, []string{"short"}, ""); err == nil {
			t.Errorf("%s published", name)
		}
	}
	if validateRevisedLesson(base, nil, []string{"short"}, "") == nil || validateRevisedLesson(nil, good, nil, "x") == nil {
		t.Error("nil lesson published")
	}
}

// "Warmer voice" changes narration wording only: never HTML, slide identity or order.
func TestRevisionVoiceChangesNarrationOnly(t *testing.T) {
	base := revisionLesson(revisionSlide("s1", "One", "Shadows line up."), revisionSlide("s2", "Two", "The moon crosses."))
	warmer := revisionLesson(revisionSlide("s1", "One", "Here is a friendly look: shadows line up."), revisionSlide("s2", "Two", "The moon crosses."))
	if err := validateRevisedLesson(base, warmer, []string{"voice"}, ""); err != nil {
		t.Fatalf("narration-only voice revision refused: %v", err)
	}
	for name, bad := range map[string]*enginev1.Lesson{
		"html changed":  revisionLesson(revisionSlide("s1", "Changed", "Warm."), revisionSlide("s2", "Two", "The moon crosses.")),
		"slide dropped": revisionLesson(revisionSlide("s1", "One", "Warm.")),
		"reordered":     revisionLesson(revisionSlide("s2", "Two", "Warm."), revisionSlide("s1", "One", "Shadows line up.")),
	} {
		if err := validateRevisedLesson(base, bad, []string{"voice"}, ""); err == nil {
			t.Errorf("voice revision with %s published", name)
		}
	}
	// With another chip or text the Lesson may change more.
	html := revisionLesson(revisionSlide("s1", "Changed", "Warm."), revisionSlide("s2", "Two", "The moon crosses."))
	if err := validateRevisedLesson(base, html, []string{"voice", "ex"}, ""); err != nil {
		t.Fatalf("combined revision refused: %v", err)
	}
}

func TestRevisionFeedbackIsAllowlistedAndBounded(t *testing.T) {
	if chips, text, err := normalizeRevisionFeedback([]string{"voice", "short"}, "  make it calm\n"); err != nil || strings.Join(chips, ",") != "short,voice" || text != "make it calm" {
		t.Fatalf("normalized: %v %q %v", chips, text, err)
	}
	for name, c := range map[string]struct {
		chips []string
		text  string
	}{
		"empty":     {nil, "  "},
		"unknown":   {[]string{"loud"}, ""},
		"repeated":  {[]string{"short", "short"}, ""},
		"too long":  {nil, strings.Repeat("x", maxRevisionText+1)},
		"control":   {nil, "bad\x00text"},
		"bad utf-8": {nil, "bad\xfftext"},
	} {
		if _, _, err := normalizeRevisionFeedback(c.chips, c.text); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	if !voiceOnlyRevision([]string{"voice"}, "") || voiceOnlyRevision([]string{"voice"}, "x") || voiceOnlyRevision([]string{"voice", "short"}, "") {
		t.Error("voice-only detection")
	}
}

// The diff is computed from the two decks and rejected whenever it no longer matches them.
func TestRevisionDiffMatchesArtifacts(t *testing.T) {
	base := revisionLesson(revisionSlide("s1", "One", "Shadows line up."), revisionSlide("s2", "Two", "The moon crosses."), revisionSlide("s3", "Three", "Stars shine."))
	next := revisionLesson(revisionSlide("s1", "One", "Shadows line up."), revisionSlide("s2", "Two", "The moon moves."), revisionSlide("s4", "Four", "An example."))
	diff := computeRevisionDiff(base, next)
	got := map[string][]string{}
	for _, c := range diff {
		got[c.Kind] = append(got[c.Kind], c.SlideIDs...)
	}
	if strings.Join(got["kept"], ",") != "s1" || strings.Join(got["changed"], ",") != "s2" || strings.Join(got["added"], ",") != "s4" || strings.Join(got["removed"], ",") != "s3" {
		t.Fatalf("diff kinds: %+v", diff)
	}
	for _, c := range diff {
		if c.Summary == "" || len(c.Summary) > maxDiffSummary {
			t.Fatalf("summary: %+v", c)
		}
	}
	if err := validateRevisionDiff(base, next, diff); err != nil {
		t.Fatalf("computed diff does not match its own artifacts: %v", err)
	}
	// Lying about a kind, an ID or coverage is caught against the stored decks.
	tamper := map[string]func([]BuilderDiffChange) []BuilderDiffChange{
		"kept is really changed": func(d []BuilderDiffChange) []BuilderDiffChange {
			return append(d, BuilderDiffChange{Kind: "kept", SlideIDs: []string{"s2"}, Summary: "x"})
		},
		"added already existed": func(d []BuilderDiffChange) []BuilderDiffChange {
			return append(d, BuilderDiffChange{Kind: "added", SlideIDs: []string{"s1"}, Summary: "x"})
		},
		"removed still present": func(d []BuilderDiffChange) []BuilderDiffChange {
			return append(d, BuilderDiffChange{Kind: "removed", SlideIDs: []string{"s1"}, Summary: "x"})
		},
		"unknown kind": func(d []BuilderDiffChange) []BuilderDiffChange {
			return append(d, BuilderDiffChange{Kind: "shorter", SlideIDs: []string{"s1"}, Summary: "x"})
		},
		"missing slide": func(d []BuilderDiffChange) []BuilderDiffChange { return d[1:] },
		"too many": func(d []BuilderDiffChange) []BuilderDiffChange {
			for range maxDiffChanges {
				d = append(d, BuilderDiffChange{Kind: "kept", SlideIDs: []string{"s1"}, Summary: "x"})
			}
			return d
		},
	}
	for name, mutate := range tamper {
		if err := validateRevisionDiff(base, next, mutate(append([]BuilderDiffChange(nil), diff...))); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	// Large decks aggregate per kind and stay inside the catalogue bounds.
	var many, replaced []*enginev1.Slide
	for i := range 30 {
		id := "m" + string(rune('a'+i%26)) + string(rune('a'+i/26))
		many = append(many, revisionSlide(id, "old", "old"))
		replaced = append(replaced, revisionSlide(id, "new", "new"))
	}
	big := computeRevisionDiff(revisionLesson(many...), revisionLesson(replaced...))
	if len(big) > maxDiffChanges || validateRevisionDiff(revisionLesson(many...), revisionLesson(replaced...), big) != nil {
		t.Fatalf("aggregated diff: %+v", big)
	}
}

// A failed or stopped revision publishes an error on the session's existing head: the session
// returns to preview_ready and the publication names no version, so selection is untouched.
func TestFailedRevisionKeepsHead(t *testing.T) {
	r := builderRevision{ID: "11111111-1111-4111-8111-111111111111", SessionID: "22222222-2222-4222-8222-222222222222", Round: 2}
	for _, reason := range []string{"unavailable", "timeout", "stopped", "invalid_response", "limit_exceeded", "conflict"} {
		pub := revisionFailurePublication(r, reason, 30)
		if pub.state != "preview_ready" || pub.version != nil || pub.course != nil || pub.job == nil || *pub.job != r.ID {
			t.Fatalf("%s publication: %+v", reason, pub)
		}
		turn, err := NewBuilderTurn(r.SessionID, 5, pub.turnID, pub.blocks(5), pub.owns)
		if err != nil {
			t.Fatalf("%s turn invalid: %v", reason, err)
		}
		block := turn.Blocks[0]
		retry := false
		for _, a := range block.Actions {
			retry = retry || a.Kind == "retry_job"
		}
		if block.Type != "status.error" || block.Payload["reason_code"] != reason || retry != (reason != "conflict") {
			t.Fatalf("%s block: %+v", reason, block)
		}
	}
}
