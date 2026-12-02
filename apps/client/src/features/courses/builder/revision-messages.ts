// Copy for the Preview panel's version switch and the refine card. Chip labels follow the
// design: the id is what the API accepts, the label is what the learner reads.
export const revisionCopy = {
  version: "Version",
  seeVersion: (n: number) => `See v${n}`,
  versionLabel: (n: number) => `v${n}`,
  motionHtml: "Motion HTML",
  play: "Play preview",
  pause: "Pause preview",
  replay: "Replay preview",
  aboutMinutes: (ms: number) =>
    `about ${Math.max(1, Math.ceil(ms / 60000))} min`,
  ready: (n: number) =>
    `Lesson 1 is ready (version ${n}). It's open in the preview panel. What should change?`,
  quick: "Quick changes · choose any",
  chips: {
    short: "Shorter",
    ex: "More examples",
    simple: "Simpler words",
    voice: "Warmer voice",
    quiz: "Harder quiz",
  } as Record<string, string>,
  update: "Update lesson",
  updating: "Updating",
  approve: "Approve · build the rest",
  approveSoon: "Approval opens soon.",
  latestOnly: "Switch to the latest version to update it.",
  needFeedback: "Pick a quick change or write what to change.",
  conflict: "The lesson changed meanwhile. The latest version is shown.",
  failed: "That did not go through. Try again.",
  reword: "Try rewording your feedback.",
  selectFailed: "The version could not be switched. Try again.",
  free: "Updating is free.",
};
export type RevisionCopy = typeof revisionCopy;
