import { useEffect, useState } from "react";
import type { BuilderSessionRequest } from "./api";

/** One owner-readable lesson preview version: its slides only, never the test or retry pools. */
export type PreviewVersion = {
  version_id: string;
  version_number: number;
  course_id: string;
  plan_revision: number;
  slide_count: number;
  duration_ms: number;
  manifest_ref: string;
  slides: {
    slide_id: string;
    html: string;
    duration_ms: number;
    narration: string;
    /** Present only when the chosen guide Character narrates; plain narration has none. */
    segments?: {
      speaker_key: string;
      speaker_label: string;
      text: string;
      expression: string;
      start_ms: number;
      duration_ms: number;
    }[];
  }[];
};

export const previewPath = (sessionId: string, versionId: string) =>
  `/v1/builder-sessions/${encodeURIComponent(sessionId)}/previews/${encodeURIComponent(versionId)}`;

export type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "failed" }
  | { status: "ready"; version: PreviewVersion };

/** Loads the selected version. Each version id is its own immutable document, so a change of id
 * discards the old deck before the new one arrives. */
export function usePreviewVersion(
  request: BuilderSessionRequest,
  sessionId: string,
  versionId: string | null,
): PreviewState {
  const [loaded, setLoaded] = useState<{
    id: string;
    state: PreviewState;
  } | null>(null);
  useEffect(() => {
    if (!versionId) return;
    let live = true;
    request<PreviewVersion>(previewPath(sessionId, versionId), "GET").then(
      (version) => {
        if (live)
          setLoaded({ id: versionId, state: { status: "ready", version } });
      },
      () => {
        if (live) setLoaded({ id: versionId, state: { status: "failed" } });
      },
    );
    return () => {
      live = false;
    };
  }, [request, sessionId, versionId]);
  if (!versionId) return { status: "idle" };
  return loaded?.id === versionId ? loaded.state : { status: "loading" };
}

/** One row of the version list: metadata only, never slides. */
export type PreviewListItem = {
  version_id: string;
  version_number: number;
  base_version_id: string | null;
  plan_revision: number;
  stale: boolean;
  slide_count: number;
  duration_ms: number;
};
export type PreviewList = {
  head_version_id: string | null;
  selected_version_id: string | null;
  versions: PreviewListItem[];
};

export const previewsPath = (sessionId: string) =>
  `/v1/builder-sessions/${encodeURIComponent(sessionId)}/previews`;

/** Every version of the session, in order. Re-read when the head moves (a revision landed). */
export function usePreviewList(
  request: BuilderSessionRequest,
  sessionId: string,
  headId: string | null,
): PreviewListItem[] {
  const [loaded, setLoaded] = useState<{
    head: string;
    versions: PreviewListItem[];
  } | null>(null);
  useEffect(() => {
    if (!headId) return;
    let live = true;
    request<PreviewList>(previewsPath(sessionId), "GET").then(
      (list) => {
        if (live) setLoaded({ head: headId, versions: list.versions });
      },
      () => {
        /* The switcher falls back to the head alone until the next head change. */
      },
    );
    return () => {
      live = false;
    };
  }, [request, sessionId, headId]);
  return headId && loaded?.head === headId ? loaded.versions : [];
}

/** Where `time` falls in the deck: the slides play back to back. */
export function slideIndexAt(
  slides: readonly { duration_ms: number }[],
  time: number,
): number {
  let start = 0;
  for (let i = 0; i < slides.length; i += 1) {
    const end = start + slides[i].duration_ms;
    if (time < end) return i;
    start = end;
  }
  return Math.max(0, slides.length - 1);
}
export const slideStartAt = (
  slides: readonly { duration_ms: number }[],
  index: number,
): number =>
  slides.slice(0, index).reduce((sum, slide) => sum + slide.duration_ms, 0);
