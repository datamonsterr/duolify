import { useEffect } from "react";
import { trackBuilderPreviewOpened } from "./analytics";
import { PreviewSlide } from "./PreviewSlide";
import { VersionSwitcher } from "./VersionSwitcher";
import type { PreviewListItem, PreviewState } from "./preview";
import { revisionCopy as rc } from "./revision-messages";
import "./preview-panel.css";

/** The Preview panel's lesson: version switch, the selected version's deck and, on a later
 * version, a quick link back to v1. Selecting never costs credits and never changes the head. */
export function PreviewPanel({
  state,
  versions,
  selectedId,
  busy = false,
  lessonTitle,
  onSelect,
}: {
  state: PreviewState;
  versions: readonly PreviewListItem[];
  selectedId: string | null;
  busy?: boolean;
  lessonTitle?: string;
  onSelect: (versionId: string) => void;
}) {
  const first = versions[0];
  const shown = versions.find((v) => v.version_id === selectedId);
  const shownReady = state.status === "ready";
  useEffect(() => {
    if (shown && shownReady) trackBuilderPreviewOpened(shown);
  }, [shown, shownReady]);
  const switcher = (
    <VersionSwitcher
      versions={versions}
      selectedId={selectedId}
      disabled={busy}
      onSelect={onSelect}
    />
  );
  const showingLater = !!first && selectedId !== first.version_id;
  return (
    <div className="builder-blocks preview-panel">
      <PreviewSlide state={state} lessonTitle={lessonTitle} aside={switcher} />
      {showingLater && (
        <button
          type="button"
          className="preview-link"
          disabled={busy}
          onClick={() => onSelect(first.version_id)}
        >
          {rc.seeVersion(first.version_number)}
        </button>
      )}
    </div>
  );
}
