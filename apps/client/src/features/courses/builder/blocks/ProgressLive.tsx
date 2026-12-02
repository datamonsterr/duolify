import { ActionButton, copyFor, Icon, labelFor, type Props } from "./shared";

/** The approved build of the remaining lessons (CB16) reads "Building lessons N of M". */
const BUILD_STEP = "build_lessons";
export function ProgressLive(props: Props<"progress.live">) {
  const p = props.block.payload;
  const c = copyFor(props);
  const known = p.total_count !== null && p.total_count > 0;
  const building = p.step_id === BUILD_STEP;
  const finished =
    building && !p.can_stop && p.completed_count >= (p.total_count ?? 0);
  const percent =
    known && p.total_count! > 0
      ? (p.completed_count / p.total_count!) * 100
      : 0;
  return (
    <div className="bb-card">
      <div className="bb-options">
        {!finished && <Icon name="spin" />}
        <b className="bb-grow" dir="auto">
          {finished
            ? c.lessonsBuilt
            : building
              ? `${c.buildingLessons} ${p.completed_count} ${c.of} ${p.total_count ?? 0}`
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
        aria-valuemax={known ? p.total_count! : undefined}
        aria-valuenow={known ? p.completed_count : undefined}
      >
        <i style={{ width: known ? `${percent}%` : undefined }} />
      </div>
      <div className="bb-progress-detail" role="status">
        <span>
          {p.completed_count}
          {known ? ` / ${p.total_count}` : ""} {c.completed}
        </span>
        {p.checkpoint_ids.map((id) => (
          <span className="bb-saved" key={id} dir="auto">
            {labelFor(props, id)} · {c.saved}
          </span>
        ))}
      </div>
    </div>
  );
}
