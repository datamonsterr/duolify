import {
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { SandboxFrame } from "../../lesson-player/SandboxFrame";
import { sandboxDocument } from "../../player/manifest";
import { PlaybackClock } from "../../player/playback";
import { planCardCopy as pc } from "./plan-card-messages";
import { slideIndexAt, slideStartAt } from "./preview";
import type { PreviewState, PreviewVersion } from "./preview";
import { revisionCopy as rc } from "./revision-messages";

/** The Preview panel's lesson: the slides of one immutable version in the sandbox frame. Playing a
 * preview only drives a local clock: it records no progress, XP or completion. Changing the version
 * remounts the deck, so playback restarts at time zero on the first slide. */
export function PreviewSlide({
  state,
  lessonTitle,
  aside,
}: {
  state: PreviewState;
  /** Shown beside the lesson label, for example the version switch. */
  aside?: ReactNode;
  /** Title of lesson 1 in the saved plan outline; absent until the outline loads. */
  lessonTitle?: string;
}) {
  if (state.status === "idle") return null;
  // The header holds the version switch in every state, so it keeps focus while a version loads.
  return (
    <section className="preview-slide" aria-label={pc.previewTitle}>
      <header>
        {state.status === "ready" && (
          <h3 dir="auto">
            {lessonTitle ? pc.lessonHeading(lessonTitle) : pc.previewTitle}
            <span className="preview-sr">
              {pc.headingVersion(state.version.version_number)}
            </span>
          </h3>
        )}
        {aside}
      </header>
      {state.status === "loading" && <p role="status">{pc.previewLoading}</p>}
      {state.status === "failed" && <p role="alert">{pc.previewFailed}</p>}
      {state.status === "ready" && (
        <Deck key={state.version.version_id} version={state.version} />
      )}
    </section>
  );
}

function Deck({ version }: { version: PreviewVersion }) {
  const slides = version.slides;
  const total = useMemo(
    () => Math.max(1, slideStartAt(slides, slides.length)),
    [slides],
  );
  const clock = useMemo(() => new PlaybackClock(total, 0), [total]);
  const playback = useSyncExternalStore(clock.subscribe, clock.snapshot);
  useEffect(() => {
    if (!playback.playing) return;
    const timer = window.setInterval(() => clock.tick(performance.now()), 100);
    return () => window.clearInterval(timer);
  }, [clock, playback.playing]);
  const index = slideIndexAt(slides, playback.time);
  const slide = slides[index];
  if (!slide) return null;
  const toSlide = (target: number) =>
    clock.seek(slideStartAt(slides, target), performance.now());
  const toggle = () => {
    const now = performance.now();
    if (playback.ended) clock.replay(now);
    else if (playback.playing) clock.pause(now);
    else clock.play(now);
  };
  return (
    <div className="preview-slide-body">
      <div className="preview-stage">
        <SandboxFrame
          title={`${pc.previewTitle} ${index + 1}`}
          referrerPolicy="no-referrer"
          html={sandboxDocument(slide.html, "", false, undefined, false, true)}
        />
        {slide.segments && slide.segments.length > 0 ? (
          <div className="preview-slide-narration">
            {slide.segments.map((segment) => (
              <p key={`${segment.speaker_key}-${segment.start_ms}`} dir="auto">
                <span className="preview-face" aria-hidden="true">
                  {Array.from(segment.speaker_label)[0]}
                </span>
                <span>
                  <strong>{segment.speaker_label}</strong> {segment.text}
                </span>
              </p>
            ))}
          </div>
        ) : (
          slide.narration && (
            <div className="preview-slide-narration">
              <p dir="auto">
                <span>{slide.narration}</span>
              </p>
            </div>
          )
        )}
      </div>
      <div className="preview-slide-controls">
        <button
          type="button"
          className="preview-icon-button"
          aria-label={
            playback.ended ? rc.replay : playback.playing ? rc.pause : rc.play
          }
          aria-pressed={playback.playing}
          onClick={toggle}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true">
            {playback.playing ? (
              <path d="M8 5v14M16 5v14" />
            ) : (
              <path d="M8 5l11 7-11 7z" />
            )}
          </svg>
        </button>
        <span className="preview-slide-count">
          <span>{pc.slideOf(index + 1, slides.length)}</span>
          <span> · {rc.aboutMinutes(version.duration_ms)}</span>
        </span>
        <span className="bb-chip bb-violet">{rc.motionHtml}</span>
        {slides.length > 1 && (
          <>
            <button
              type="button"
              className="bb-button bb-secondary bb-compact"
              disabled={index === 0}
              onClick={() => toSlide(index - 1)}
            >
              {pc.previousSlide}
            </button>
            <button
              type="button"
              className="bb-button bb-secondary bb-compact"
              disabled={index + 1 >= slides.length}
              onClick={() => toSlide(index + 1)}
            >
              {pc.nextSlide}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
