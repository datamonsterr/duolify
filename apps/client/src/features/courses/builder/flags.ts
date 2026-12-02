// Course builder rollout flag. Same override scheme as guided-chat/flags.ts, but the
// default is off: the build sets `VITE_FEATURE_COURSE_BUILDER=true` to serve it, and
// a local override (`duolify.guided.course_builder` = `on` or `off`) lets e2e and QA pick a side.
const env = import.meta.env as Record<string, string | undefined>;

export function courseBuilderEnabled(): boolean {
  try {
    const local = localStorage.getItem("duolify.guided.course_builder");
    if (local === "on") return true;
    if (local === "off") return false;
  } catch {
    /* storage may be unavailable */
  }
  return env.VITE_FEATURE_COURSE_BUILDER === "true";
}

/** `POST /v1/builder-sessions/{id}/approve` is routed (CB15) and builds the remaining lessons
 * (CB16). Kept as a flag so a host or test can still render the builder without Approve. */
export const APPROVE_ROUTED = true;
