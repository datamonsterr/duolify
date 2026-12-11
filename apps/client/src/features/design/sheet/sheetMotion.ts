import "./sheet-motion.css";

/** Hold the open surface and its focus trap until the exit finishes. */
export function closeWithSheetMotion(
  surface: HTMLElement | null,
  close: () => void,
) {
  if (!surface) {
    close();
    return;
  }
  if (surface.hasAttribute("data-sheet-closing")) return;

  surface.setAttribute("data-sheet-closing", "");
  const exit = surface
    .getAnimations?.()
    .find(
      (animation) => (animation as CSSAnimation).animationName === "sheet-exit",
    );
  const finish = () => {
    if (surface.isConnected && surface.hasAttribute("data-sheet-closing")) {
      surface.removeAttribute("data-sheet-closing");
      close();
    }
  };
  if (exit && exit.effect?.getComputedTiming().endTime) {
    // A preference change can cancel a running exit. Dismiss in either case.
    void exit.finished.then(finish, finish);
  } else {
    finish();
  }
}
