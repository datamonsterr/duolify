import type { Interaction } from "../player/manifest";

/**
 * Cards of one kind group still to show on a Slide, in manifest order. The opening card is the
 * Guess first; the closing cards (Explain why, then Free recall) can share the final Slide, so
 * the player queues all of them instead of showing the first only.
 */
export function pendingCards(
  interactions: readonly Interaction[] | undefined,
  slideId: string,
  guess: boolean,
  done: ReadonlySet<string>,
  lessonId: string,
): Interaction[] {
  return (interactions ?? []).filter(
    (c) =>
      c.slide_id === slideId &&
      (c.kind === "guess_first") === guess &&
      !done.has(`${lessonId}:${c.checkpoint_id}`),
  );
}
