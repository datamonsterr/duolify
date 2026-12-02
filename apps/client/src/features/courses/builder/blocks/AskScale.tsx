import { actionFor, copyFor, Icon, type Props } from "./shared";
export function AskScale(props: Props<"ask.scale">) {
  const { block } = props;
  const p = block.payload;
  const c = copyFor(props);
  const action = actionFor(block, "answer");
  const disabled = props.disabled || !props.onAction || !action;
  const submit = (value: string | number) => {
    if (action && !disabled) props.onAction?.(action, value);
  };
  const estimate = (
    <span dir="auto" className="bb-chip bb-success">
      {c.about} {p.estimate_count} {c.lessons}
    </span>
  );
  return (
    <div className="bb-card">
      <div className="bb-label">{c[p.field]}</div>
      {p.field === "days_per_week" ? (
        <div className="bb-options bb-stepper">
          <button
            type="button"
            className="bb-square"
            aria-label={c.fewer}
            disabled={disabled || Number(p.value) <= p.min!}
            onClick={() => submit(Math.max(p.min!, Number(p.value) - p.step!))}
          >
            −
          </button>
          <output aria-label={c.days_per_week}>{p.value}</output>
          <button
            type="button"
            className="bb-square"
            aria-label={c.more}
            disabled={disabled || Number(p.value) >= p.max!}
            onClick={() => submit(Math.min(p.max!, Number(p.value) + p.step!))}
          >
            <Icon name="plus" />
          </button>
          {estimate}
        </div>
      ) : (
        <div className="bb-segments" role="group" aria-label={c[p.field]}>
          {p.choices?.map((choice) => (
            <button
              type="button"
              className="bb-choice"
              key={choice}
              aria-pressed={choice === p.value}
              disabled={disabled}
              onClick={() => submit(choice)}
            >
              {p.field === "duration"
                ? c[choice as "2w" | "1m" | "3m" | "ongoing"]
                : `${choice} ${c.min}`}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
