package courses

import (
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	enginev1 "github.com/datamonsterr/duolify/services/api/gen/duolify/engine/v1"
)

// CB13: revision requests and the structured diff between two immutable decks. The diff is computed
// by the API from the two stored artifacts and re-validated against them before it is published;
// the Engine proposes only the new Lesson, never its own description of what changed.

// Allowlisted refinement chips and bounds. The stricter of these and the Engine's bounds wins.
var revisionChips = []string{"short", "ex", "simple", "voice", "quiz"}

const (
	maxRevisionText = 2000
	maxDiffChanges  = 20
	maxDiffSummary  = 500
	maxDiffSlideIDs = 100
	diffAdded       = "added"
	diffRemoved     = "removed" // shown as "Shorter" by the preview
	diffChanged     = "changed"
	diffKept        = "kept"
	diffMaxPerSlide = maxDiffChanges - 1 // one entry is reserved for the aggregated "kept" item
)

// BuilderDiffChange is one allowlisted entry of a preview.diff block.
type BuilderDiffChange struct {
	Kind     string   `json:"kind"`
	SlideIDs []string `json:"slide_ids"`
	Summary  string   `json:"summary"`
}

var errRevisionInput = errors.New("invalid revision feedback")

// normalizeRevisionFeedback validates chips (known, unique) and text (bounded, printable) and
// returns them in display order. A revision needs at least one of them.
func normalizeRevisionFeedback(chips []string, text string) ([]string, string, error) {
	text = strings.TrimSpace(text)
	if !utf8.ValidString(text) || utf8.RuneCountInString(text) > maxRevisionText {
		return nil, "", errRevisionInput
	}
	for _, r := range text {
		if r < 0x20 && r != '\n' && r != '\t' || r == 0x7f {
			return nil, "", errRevisionInput
		}
	}
	seen := map[string]bool{}
	for _, c := range chips {
		if !slices.Contains(revisionChips, c) || seen[c] {
			return nil, "", errRevisionInput
		}
		seen[c] = true
	}
	if len(chips) == 0 && text == "" {
		return nil, "", errRevisionInput
	}
	ordered := []string{}
	for _, c := range revisionChips {
		if seen[c] {
			ordered = append(ordered, c)
		}
	}
	return ordered, text, nil
}

// voiceOnlyRevision reports a "warmer voice" request with no other chip or text: it may change
// narration wording only, never a slide's HTML, identity or order.
func voiceOnlyRevision(chips []string, text string) bool {
	return len(chips) == 1 && chips[0] == "voice" && text == ""
}

func slideSignature(s *enginev1.Slide) string {
	return s.GetHtml() + "\x00" + s.GetNarration()
}

// computeRevisionDiff compares two decks by slide ID. Kept slides are byte-identical in HTML and
// narration; changed slides share an ID but differ; added slides are new IDs; removed slides exist
// only in the base. The result is bounded to the preview.diff catalogue (<= 20 entries).
func computeRevisionDiff(base, next *enginev1.Lesson) []BuilderDiffChange {
	old := map[string]*enginev1.Slide{}
	for _, s := range base.GetSlides() {
		old[s.SlideId] = s
	}
	type item struct {
		kind, id, summary string
	}
	var items []item
	var kept []string
	var keptPositions []string
	present := map[string]bool{}
	for i, s := range next.GetSlides() {
		present[s.SlideId] = true
		position := strconv.Itoa(i + 1)
		prev, existed := old[s.SlideId]
		switch {
		case !existed:
			items = append(items, item{diffAdded, s.SlideId, "Slide " + position + " added"})
		case slideSignature(prev) == slideSignature(s):
			kept = append(kept, s.SlideId)
			keptPositions = append(keptPositions, position)
		case prev.GetHtml() == s.GetHtml():
			items = append(items, item{diffChanged, s.SlideId, "Slide " + position + " narration reworded"})
		default:
			items = append(items, item{diffChanged, s.SlideId, "Slide " + position + " changed"})
		}
	}
	for i, s := range base.GetSlides() {
		if !present[s.SlideId] {
			items = append(items, item{diffRemoved, s.SlideId, "Slide " + strconv.Itoa(i+1) + " removed"})
		}
	}
	var changes []BuilderDiffChange
	if len(items) <= diffMaxPerSlide {
		for _, it := range items {
			changes = append(changes, BuilderDiffChange{Kind: it.kind, SlideIDs: []string{it.id}, Summary: it.summary})
		}
	} else {
		// Too many to list one by one: one aggregated entry per kind.
		for _, kind := range []string{diffAdded, diffChanged, diffRemoved} {
			var ids []string
			for _, it := range items {
				if it.kind == kind {
					ids = append(ids, it.id)
				}
			}
			if len(ids) > 0 {
				changes = append(changes, BuilderDiffChange{Kind: kind, SlideIDs: ids[:min(len(ids), maxDiffSlideIDs)], Summary: fmt.Sprintf("%d slides %s", len(ids), kind)})
			}
		}
	}
	if len(kept) > 0 {
		summary := "Slides " + strings.Join(keptPositions, ", ") + " kept"
		if len(keptPositions) == 1 {
			summary = "Slide " + keptPositions[0] + " kept"
		}
		if len(summary) > maxDiffSummary {
			summary = fmt.Sprintf("%d slides kept", len(kept))
		}
		changes = append(changes, BuilderDiffChange{Kind: diffKept, SlideIDs: kept[:min(len(kept), maxDiffSlideIDs)], Summary: summary})
	}
	if changes == nil {
		changes = []BuilderDiffChange{}
	}
	return changes
}

// validateRevisionDiff checks a diff against the two artifacts it describes. It is run again before
// publication, so a stored or proposed diff that no longer matches the decks is never shown.
func validateRevisionDiff(base, next *enginev1.Lesson, changes []BuilderDiffChange) error {
	if len(changes) > maxDiffChanges {
		return errors.New("diff too large")
	}
	old := map[string]*enginev1.Slide{}
	for _, s := range base.GetSlides() {
		old[s.SlideId] = s
	}
	current := map[string]*enginev1.Slide{}
	for _, s := range next.GetSlides() {
		current[s.SlideId] = s
	}
	listed := map[string]bool{}
	for _, c := range changes {
		if len(c.SlideIDs) == 0 && c.Kind != diffKept || len(c.SlideIDs) > maxDiffSlideIDs || len(c.Summary) > maxDiffSummary {
			return errors.New("invalid diff entry")
		}
		for _, id := range c.SlideIDs {
			prev, wasThere := old[id]
			now, isThere := current[id]
			switch c.Kind {
			case diffAdded:
				if wasThere || !isThere {
					return errors.New("added slide mismatch")
				}
			case diffRemoved:
				if !wasThere || isThere {
					return errors.New("removed slide mismatch")
				}
			case diffChanged:
				if !wasThere || !isThere || slideSignature(prev) == slideSignature(now) {
					return errors.New("changed slide mismatch")
				}
			case diffKept:
				if !wasThere || !isThere || slideSignature(prev) != slideSignature(now) {
					return errors.New("kept slide mismatch")
				}
			default:
				return errors.New("unknown diff kind")
			}
			if listed[c.Kind+"/"+id] {
				return errors.New("duplicate diff slide")
			}
			listed[c.Kind+"/"+id] = true
		}
	}
	// Aggregated entries may omit slides beyond the ID bound, so completeness is only required
	// when nothing was truncated; every slide of the new deck is otherwise named exactly once.
	truncated := false
	for _, c := range changes {
		truncated = truncated || len(c.SlideIDs) == maxDiffSlideIDs
	}
	if !truncated {
		for id := range current {
			named := 0
			for _, kind := range []string{diffAdded, diffChanged, diffKept} {
				if listed[kind+"/"+id] {
					named++
				}
			}
			if named != 1 {
				return errors.New("diff does not cover the new deck")
			}
		}
		for id := range old {
			if _, still := current[id]; !still && !listed[diffRemoved+"/"+id] {
				return errors.New("diff does not cover the base deck")
			}
		}
	}
	return nil
}

// revisionChangesDeck reports whether the revised Lesson differs from its base at all. A revision
// that changes nothing is refused: it would only add a duplicate version.
func revisionChangesDeck(base, next *enginev1.Lesson) bool {
	if len(base.GetSlides()) != len(next.GetSlides()) {
		return true
	}
	for i, s := range next.GetSlides() {
		if s.SlideId != base.Slides[i].SlideId || slideSignature(s) != slideSignature(base.Slides[i]) {
			return true
		}
	}
	return len(next.GetTest()) != len(base.GetTest())
}

// validateRevisedLesson is the publication gate for a revision: a complete valid Lesson with its
// required test and retry pools, not identical to its base, and, for a voice-only request,
// narration wording only.
func validateRevisedLesson(base, next *enginev1.Lesson, chips []string, text string) error {
	if next == nil || base == nil {
		return errors.New("lesson missing")
	}
	if err := validatePreviewLesson(next); err != nil {
		return err
	}
	if !revisionChangesDeck(base, next) {
		return errors.New("revision changed nothing")
	}
	if voiceOnlyRevision(chips, text) {
		if len(next.Slides) != len(base.Slides) {
			return errors.New("voice revision changed the deck")
		}
		for i, s := range next.Slides {
			if s.SlideId != base.Slides[i].SlideId || s.Html != base.Slides[i].Html {
				return errors.New("voice revision changed the deck")
			}
		}
	}
	return nil
}
