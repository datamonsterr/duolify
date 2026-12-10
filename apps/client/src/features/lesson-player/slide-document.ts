import { generatedCharacterDocument } from "../characters/playback";
import {
  sandboxDocument,
  type Manifest,
  type ManifestSlide,
} from "../player/manifest";

export function playerSlideDocument(
  html: string,
  manifest: Pick<Manifest, "asset_origin" | "cast">,
  slide: ManifestSlide,
  reduced: boolean,
  cached: boolean,
  offline: boolean,
  timelineEnabled?: boolean,
  slideIndex = 0,
) {
  const cast =
    manifest.cast && slide.segments?.length
      ? generatedCharacterDocument(
          { ...slide, segments: slide.segments },
          manifest.cast,
          reduced,
          offline,
        )
      : "";
  return sandboxDocument(
    cast + html,
    manifest.asset_origin,
    reduced,
    slide,
    cached,
    timelineEnabled,
    slideIndex,
  );
}
