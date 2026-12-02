import { ActionButton, copyFor, Icon, type Props } from "./shared";
export function PreviewLesson(props: Props<"preview.lesson">) {
  const p = props.block.payload;
  const c = copyFor(props);
  return (
    <div className="bb-card bb-preview">
      <div className="bb-slide">
        {props.renderLessonThumbnail?.(p) ?? <b>{c.lesson}</b>}
        <span dir="auto" className="bb-chip bb-credit">
          {p.slide_count} {p.slide_count === 1 ? c.slide : c.slides}
        </span>
      </div>
      <div className="bb-preview-info" dir="auto">
        <b>
          {c.lesson} · {c.versionPrefix}
          {p.version_number}
        </b>
        <span>
          {c.about} {Math.ceil(p.duration_ms / 60000)} {c.min}
        </span>
        {p.stale && (
          <span dir="auto" className="bb-chip bb-warning">
            {c.recheck}
          </span>
        )}
        <ActionButton {...props} kind="open_preview" secondary>
          <Icon name="eye" small />
          {c.preview}
        </ActionButton>
      </div>
    </div>
  );
}
