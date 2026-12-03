// Copy for the plan card, the free create confirmation and the preview outline.
export const planCardCopy = {
  steps: {
    plan: { label: "Draft outline", sub: "" },
    create: { label: "Create course", sub: "Saved to your library" },
    preview: {
      label: "Write lesson 1 preview",
      sub: "Motion HTML slides you review first",
    },
    review: {
      label: "Review with you",
      sub: "Refine lesson 1 until you approve it",
    },
    build: {
      label: "Build remaining lessons",
      sub: "Starts after you approve",
    },
  } as Record<string, { label: string; sub: string }>,
  units: "units",
  lessons: "lessons",
  stale:
    "Your details changed after this plan. Make a new plan before creating.",
  readyTitle: "Ready to create",
  readyBody:
    "Creates the course and writes lesson 1 as a preview. You review it before I write the rest.",
  free: "Free. You are charged only when you approve.",
  creating: "Creating your course",
  createFailed: "The course was not created. Try again.",
  outlineTitle: "Course outline",
  outlineStale: "Out of date",
  previewTitle: "Lesson 1 preview",
  headingVersion: (n: number) => ` · v${n}`,
  lessonHeading: (title: string) => `Lesson 1 · ${title}`,
  chipOutline: "Outline",
  chipLesson: (n: number) => `Lesson 1 · v${n}`,
  previewLoading: "Loading the preview",
  previewFailed: "The preview could not be loaded. Reopen it to try again.",
  previousSlide: "Previous slide",
  nextSlide: "Next slide",
  slideOf: (n: number, total: number) => `Slide ${n} of ${total}`,
  unitsCount: (n: number) => `${n} ${n === 1 ? "unit" : "units"}`,
  lessonsCount: (n: number) => `${n} ${n === 1 ? "lesson" : "lessons"}`,
};
export type PlanCardCopy = typeof planCardCopy;
