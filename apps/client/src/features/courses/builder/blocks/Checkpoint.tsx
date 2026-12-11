import {
  ActionButton,
  copyFor,
  labelFor,
  StateDot,
  type Props,
} from "./shared";
export function Checkpoint(props: Props<"checkpoint">) {
  const p = props.block.payload;
  const c = copyFor(props);
  return (
    <div className="bb-checkpoint">
      <StateDot state={p.state} />
      <div>
        <b dir="auto">{labelFor(props, p.checkpoint_id)}</b>
        <small dir="auto">
          {c[p.state]} · {p.completed_count} / {p.total_count}
        </small>
        {p.stale && (
          <span dir="auto" className="bb-chip bb-warning">
            {c.recheck}
          </span>
        )}
      </div>
      <ActionButton {...props} kind="edit_checkpoint" secondary>
        {c.edit}
      </ActionButton>
    </div>
  );
}
