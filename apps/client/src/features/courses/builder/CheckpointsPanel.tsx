import "./checkpoints.css";
import { Icon } from "../../design/Icon";
import type { Checkpoints, ReopenTarget } from "./checkpoints";
import { builderCopy as c } from "./messages";

export function CheckpointsPanel({
  model,
  onReopen,
}: {
  model: Checkpoints;
  onReopen: (target: ReopenTarget) => void;
}) {
  return (
    <div className="cp-panel">
      <div
        className="cp-bar"
        role="progressbar"
        aria-label={c.progress}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={model.percent}
      >
        <span style={{ inlineSize: `${model.percent}%` }} />
      </div>
      {model.groups.map((group) => (
        <section
          key={group.id}
          role="group"
          aria-label={group.name}
          className="cp-group"
        >
          <header className="cp-group-head">
            <b>{group.name}</b>
            {group.stale && (
              <span className="builder-chip cp-warn">{c.recheckPlan}</span>
            )}
            {group.revisit && (
              <button
                type="button"
                className="cp-link"
                onClick={() => onReopen(group.revisit!)}
              >
                {c.revisit}
              </button>
            )}
          </header>
          <ul className="cp-rows">
            {group.rows.map((row) => (
              <li key={row.id} className={`cp-row ${row.state}`}>
                <span className="cp-dot" aria-hidden="true">
                  {row.state === "done" && (
                    <Icon name="check" className="builder-icon" />
                  )}
                </span>
                <span className="cp-label">{row.label}</span>
                <span className="cp-value" data-empty={row.value === c.notYet}>
                  {row.value}
                </span>
                {row.reopen && (
                  <button
                    type="button"
                    className="cp-link"
                    aria-label={`${c.reopen} ${row.label}`}
                    onClick={() => onReopen(row.reopen!)}
                  >
                    {c.reopen}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
