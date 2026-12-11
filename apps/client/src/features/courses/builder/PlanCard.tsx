import { useId, useState } from "react";
import type { BuilderAction } from "./protocol";
import { blockCopy } from "./blocks/messages";
import { Icon, StateDot } from "./blocks/shared";
import "./blocks/blocks.css";
import "./plan-card.css";
import { planCardCopy as pc } from "./plan-card-messages";
import {
  planStepStatus,
  whyBullets,
  type PlanBlock,
  type PlanOutline,
} from "./plan-card";

/** The saved plan: numbered steps, a short "Why this plan", and the free Create confirmation.
 * Stale plans keep their content visible but cannot be created. */
export function PlanCard({
  block,
  stale,
  created,
  approved = false,
  built = false,
  busy = false,
  failed = false,
  onAction,
}: {
  block: PlanBlock;
  stale: boolean;
  created: boolean;
  approved?: boolean;
  built?: boolean;
  busy?: boolean;
  failed?: boolean;
  onAction: (action: BuilderAction) => void;
}) {
  const p = block.payload;
  const c = blockCopy;
  const [expanded, setExpanded] = useState(false);
  const whyId = useId();
  const steps = planStepStatus(p.steps, { created, stale, approved, built });
  const doneCount = steps.filter((s) => s.state === "done").length;
  const bullets = whyBullets(p.rationale);
  const action = (kind: BuilderAction["kind"]) =>
    block.actions.find((a) => a.kind === kind);
  const create = action("create_course");
  const change = action("change_details");
  const statusLabel = { done: c.done, now: c.now, next: c.next };
  return (
    <div className="plan-card">
      <div className="bb-card" data-stale={stale || undefined}>
        <h4>
          <Icon name="list" />
          {c.plan}
          <span dir="auto" className="bb-chip bb-push">
            {doneCount} {c.of} {steps.length} {c.done.toLowerCase()}
          </span>
        </h4>
        <div>
          {steps.map((step, index) => {
            const text = pc.steps[step.id];
            const sub =
              step.id === "plan"
                ? `${pc.unitsCount(p.unit_count)} · ${pc.lessonsCount(p.lesson_count)}`
                : (text?.sub ?? "");
            return (
              <div className="bb-step" key={step.id} data-step={step.id}>
                <StateDot state={step.state} index={index + 1} />
                <div>
                  <b dir="auto">
                    {text?.label ?? step.id.replace(/[-_]/g, " ")}
                  </b>
                  {sub && <small dir="auto">{sub}</small>}
                </div>
                <span
                  className={`bb-chip ${step.state === "done" ? "bb-success" : step.state === "now" ? "bb-info" : ""}`}
                >
                  {statusLabel[step.state]}
                </span>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="bb-why"
          aria-expanded={expanded}
          aria-controls={whyId}
          onClick={() => setExpanded(!expanded)}
        >
          <Icon name="chevron" small />
          {c.why}
        </button>
        <ul id={whyId} className="plan-card-why" hidden={!expanded} dir="auto">
          {bullets.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </div>
      {!created && (create || change) && (
        <div className="bb-card plan-card-ready">
          <h4>
            <Icon name="flag" />
            {pc.readyTitle}
          </h4>
          <p dir="auto">{pc.readyBody}</p>
          <p dir="auto" className="plan-card-cost">
            {pc.free}
          </p>
          {stale && (
            <p role="status" className="plan-card-stale">
              {pc.stale}
            </p>
          )}
          {failed && <p role="alert">{pc.createFailed}</p>}
          <div className="bb-options">
            {create && (
              <button
                type="button"
                className="bb-button"
                disabled={busy || stale}
                onClick={() => onAction(create)}
              >
                {busy ? pc.creating : c.create_course}
              </button>
            )}
            {change && (
              <button
                type="button"
                className="bb-button bb-secondary"
                disabled={busy}
                onClick={() => onAction(change)}
              >
                {c.change_details}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Preview panel course card with the saved outline: units and lesson counts. */
export function PlanOutlineCard({
  outline,
  stale,
}: {
  outline: PlanOutline;
  stale: boolean;
}) {
  return (
    <section className="plan-outline" aria-label={pc.outlineTitle}>
      <p className="plan-outline-label" dir="auto">
        {pc.outlineTitle} · {pc.lessonsCount(outline.lesson_count)}
        {stale && (
          <span className="bb-chip bb-warning"> {pc.outlineStale}</span>
        )}
      </p>
      <ol>
        {outline.units.map((unit, index) => (
          <li key={unit.id}>
            <span
              className={`plan-outline-dot ${index === 0 ? "now" : "todo"}`}
              aria-hidden="true"
            >
              {index + 1}
            </span>
            <div>
              <b dir="auto">{unit.title}</b>
              <small>{pc.lessonsCount(unit.lessons.length)}</small>
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}
