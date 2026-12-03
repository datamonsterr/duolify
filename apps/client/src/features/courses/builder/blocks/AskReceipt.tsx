import { ActionButton, copyFor, Icon, type Props } from "./shared";
export function AskReceipt(props: Props<"ask.receipt">) {
  const c = copyFor(props);
  const p = props.block.payload;
  return (
    <div className="bb-receipt">
      <b>
        <Icon name="check" small />
        {c.answered}
      </b>
      <span dir="auto">{p.summary}</span>
      {p.stale && <span className="bb-chip bb-warning">{c.recheck}</span>}
      <ActionButton {...props} kind="edit_checkpoint" secondary>
        {c.edit}
      </ActionButton>
    </div>
  );
}
