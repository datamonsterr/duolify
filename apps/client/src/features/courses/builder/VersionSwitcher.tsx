import { revisionCopy as rc } from "./revision-messages";
import type { PreviewListItem } from "./preview";
import "./preview-panel.css";

/** Segmented v1 / v2 / ... switch. Any ready version is selectable, not only the newest. */
export function VersionSwitcher({
  versions,
  selectedId,
  disabled = false,
  onSelect,
}: {
  versions: readonly Pick<PreviewListItem, "version_id" | "version_number">[];
  selectedId: string | null;
  disabled?: boolean;
  onSelect: (versionId: string) => void;
}) {
  if (versions.length < 2) return null;
  return (
    <div className="version-switch" role="group" aria-label={rc.version}>
      {versions.map((version) => (
        <button
          key={version.version_id}
          type="button"
          aria-pressed={version.version_id === selectedId}
          disabled={disabled}
          onClick={() => onSelect(version.version_id)}
        >
          {rc.versionLabel(version.version_number)}
        </button>
      ))}
    </div>
  );
}
