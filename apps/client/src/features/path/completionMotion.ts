// A lesson pass and its next lesson can reach the path in separate query results.
type Completion = {
  owner: string;
  courseId: string;
  done?: string;
  current?: string;
};
let completion: Completion | undefined;

export function markPathCompletion(value: Completion) {
  completion = value;
}

export function applyPathCompletionMotion(
  node: HTMLElement,
  owner: string,
  courseId: string,
  lessonId: string,
  state: "done" | "current",
) {
  const pending = completion;
  if (
    pending?.owner !== owner ||
    pending.courseId !== courseId ||
    pending[state] !== lessonId
  )
    return;
  if (state === "current") {
    const row = node.closest<HTMLElement>(".node-row");
    const previousRow = document
      .querySelector('.node[data-path-motion="done"]')
      ?.closest(".node-row");
    if (row && previousRow) {
      const previous = previousRow.getBoundingClientRect();
      const next = row.getBoundingClientRect();
      row.style.setProperty("--path-start-x", `${previous.left - next.left}px`);
      row.style.setProperty("--path-start-y", `${previous.top - next.top}px`);
    }
  }
  node.dataset.pathMotion = state;
  delete pending[state];
  if (!pending.done && !pending.current) completion = undefined;
}
