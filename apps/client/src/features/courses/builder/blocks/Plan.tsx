import { useId, useState } from "react";
import {
  ActionButton,
  copyFor,
  Icon,
  labelFor,
  StateDot,
  type Props,
} from "./shared";
export function Plan(props: Props<"plan">) {
  const p = props.block.payload;
  const c = copyFor(props);
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  return (
    <div className="bb-card">
      <h4>
        <Icon name="list" />
        {c.plan}
        <span dir="auto" className="bb-chip bb-push">
          {p.steps.filter((s) => s.state === "done").length} {c.of}{" "}
          {p.steps.length} {c.done.toLowerCase()}
        </span>
      </h4>
      <div>
        {p.steps.map((step, index) => (
          <div className="bb-step" key={step.id}>
            <StateDot state={step.state} index={index + 1} />
            <div>
              <b dir="auto">{labelFor(props, step.id)}</b>
              {index === 0 && (
                <small dir="auto">
                  {p.unit_count} {c.units} · {p.lesson_count} {c.lessons}
                </small>
              )}
            </div>
            <span
              className={`bb-chip ${step.state === "done" ? "bb-success" : step.state === "now" ? "bb-info" : ""}`}
            >
              {c[step.state]}
            </span>
          </div>
        ))}
      </div>
      <button
        type="button"
        className="bb-why"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name="chevron" small />
        {c.why}
      </button>
      <p id={id} hidden={!expanded} dir="auto">
        {p.rationale}
      </p>
      <div className="bb-options">
        {(
          [
            "confirm_brief",
            "create_course",
            "change_details",
            "retry_plan",
          ] as const
        ).map((kind) => (
          <ActionButton
            {...props}
            key={kind}
            kind={kind}
            secondary={kind === "change_details"}
          >
            {c[kind]}
          </ActionButton>
        ))}
      </div>
    </div>
  );
}
