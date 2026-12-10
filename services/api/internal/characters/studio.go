package characters

import "context"

// StudioCharacter is the trusted presentation input to the Studio compiler.
// Character IDs, persona fields and raw creation requests stay in the API.
type StudioCharacter struct {
	Name        string            `json:"name"`
	Expressions map[string]string `json:"expressions"`
	Poses       map[string]string `json:"poses,omitempty"`
}

// StudioCast projects the Course's pinned cast after checking its current suppression state.
func (s *Service) StudioCast(ctx context.Context, pinned LessonCastSnapshot) map[string]StudioCharacter {
	safe := s.SafeCast(ctx, pinned)
	cast := make(map[string]StudioCharacter)
	for slot, key := range map[string]string{"host": "guide", "sidekick": "supporter", "guest": "supporter_2"} {
		speaker, found := safe.Speakers[key]
		if !found || speaker.Suppressed || speaker.IsProvisional {
			continue
		}
		if projected, ok := studioCharacter(speaker); ok {
			cast[slot] = projected
		}
	}
	return cast
}

func studioCharacter(speaker PinnedSpeaker) (StudioCharacter, bool) {
	if ValidateSpec(&speaker.Spec) != nil {
		return StudioCharacter{}, false
	}
	out := StudioCharacter{Name: speaker.Spec.Info.Name, Expressions: map[string]string{}}
	if speaker.Document == nil {
		for _, expression := range validExpressions {
			art, err := CompileSVG(&speaker.Spec, expression)
			if err != nil {
				return StudioCharacter{}, false
			}
			out.Expressions[expression] = art
		}
		return out, true
	}
	if ValidateSpecV2(speaker.Document) != nil {
		return StudioCharacter{}, false
	}
	out.Name = speaker.Document.Info.Name
	out.Poses = map[string]string{}
	for _, expression := range validExpressions {
		art, err := CompileV2(speaker.Document, ViewBody, "idle", expression)
		if err != nil {
			return StudioCharacter{}, false
		}
		out.Expressions[expression] = art
	}
	for pose, expression := range map[string]string{
		"idle": "idle", "talk": "happy", "point": "idle", "think": "thinking",
		"celebrate": "celebrate", "wave": "happy", "shrug": "sad",
	} {
		art, err := CompileV2(speaker.Document, ViewBody, pose, expression)
		if err != nil {
			return StudioCharacter{}, false
		}
		out.Poses[pose] = art
	}
	return out, true
}
