import { ActionButton, copyFor, Icon, labelFor, type Props } from "./shared";

/** The approved build of the remaining lessons (CB16) reads "Building lessons N of M". */
const BUILD_STEP = "build_lessons";
export function ProgressLive(props: Props<"progress.live">) {
  const p = props.block.payload;
  const c = copyFor(props);
  const total = p.total_count ?? 0;
  const known = total > 0;
  const building = p.step_id === BUILD_STEP;
  const finished =
    building && known && !p.can_stop && p.completed_count >= total;
  const percent = known ? (p.completed_count / total) * 100 : 0;
  return (
    <div className="bb-card">
      <div className="bb-options">
        {!finished && <Icon name="spinner" />}
        <b className="bb-grow" dir="auto">
          {finished
            ? c.lessonsBuilt
            : building
              ? `${c.buildingLessons} ${p.completed_count} ${c.of} ${total}`
              : labelFor(props, p.step_id)}
        </b>
        {p.can_stop && (
          <ActionButton {...props} kind="stop_job" secondary>
            <Icon name="stop" small />
            {c.stop}
          </ActionButton>
        )}
      </div>
      <div
        className="bb-bar"
        role="progressbar"
        aria-label={c.working}
        aria-valuemin={0}
        aria-valuemax={known ? total : undefined}
        aria-valuenow={known ? p.completed_count : undefined}
      >
        <i style={{ width: known ? `${percent}%` : undefined }} />
      </div>
      <div className="bb-progress-detail" role="status">
        <span>
          {p.completed_count}
          {known ? ` / ${total}` : ""} {c.completed}
        </span>
        {p.checkpoint_ids.map((id) => (
          <span className="bb-saved" key={id} dir="auto">
            {building && id === "lesson_installed"
              ? c.lessonSaved
              : building && id === "remaining_lessons"
                ? c.moreLessonsSaved(p.completed_count)
                : `${labelFor(props, id)} · ${c.saved}`}
          </span>
        ))}
      </div>
    </div>
  );
}
