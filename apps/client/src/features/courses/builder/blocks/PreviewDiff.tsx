import { copyFor, Icon, type Props } from "./shared";
const tones = {
  added: "bb-success",
  removed: "bb-warning",
  changed: "bb-warning",
  kept: "bb-info",
};
export function PreviewDiff(props: Props<"preview.diff">) {
  const p = props.block.payload;
  const c = copyFor(props);
  return (
    <div className="bb-card">
      <h4>
        <Icon name="retry" />
        {c.changes}
      </h4>
      <div className="bb-diff">
        {p.changes.map((change, index) => (
          <div className="bb-diff-row" key={index}>
            <span className={`bb-tag ${tones[change.kind]}`}>
              {c[change.kind]}
            </span>
            <span dir="auto">{change.summary}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
