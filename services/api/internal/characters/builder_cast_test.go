package characters

import "testing"

func TestBuilderGuideCastPinsOnlyTheChosenGuide(t *testing.T) {
	spec := DefaultGuideFixture()
	spec.Info.Name = "Nova"
	cast := BuilderGuideCast(Record{ID: "11111111-1111-4111-8111-111111111111", Version: 3, Spec: spec})
	guide, ok := cast.Speakers["guide"]
	if len(cast.Speakers) != 1 || !ok || guide.CharacterID != "11111111-1111-4111-8111-111111111111" || guide.CharacterVersion != 3 || guide.Spec.Info.Name != "Nova" || guide.IsProvisional {
		t.Fatalf("guide cast: %+v", cast)
	}
	if cast.CastSource != "custom" || cast.FallbackUsed {
		t.Fatalf("source: %+v", cast)
	}
}
