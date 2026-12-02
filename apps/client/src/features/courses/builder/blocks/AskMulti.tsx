import { useState } from "react";
import { ActionButton, actionFor, copyFor, Icon, type Props } from "./shared";
export function AskMulti(props: Props<"ask.multi">) {
  const { block } = props;
  const p = block.payload;
  const c = copyFor(props);
  const [selected, setSelected] = useState(p.selected_ids);
  const blocked =
    props.disabled || !props.onAction || !actionFor(block, "answer");
  return (
    <div className="bb-card">
      <div className="bb-label" dir="auto">
        {p.prompt}
      </div>
      <div className="bb-options" role="group" aria-label={p.prompt}>
        {p.options.map((option) => {
          const on = selected.includes(option.id);
          return (
            <button
              type="button"
              key={option.id}
              className="bb-choice"
              aria-pressed={on}
              disabled={blocked || (!on && selected.length >= p.max)}
              onClick={() =>
                setSelected((now) =>
                  on
                    ? now.filter((id) => id !== option.id)
                    : [...now, option.id],
                )
              }
            >
              {on && <Icon name="check" small />}
              {option.label}
            </button>
          );
        })}
      </div>
      <div>
        <ActionButton
          compact
          {...props}
          kind="answer"
          value={selected}
          disabled={blocked || selected.length < p.min}
        >
          {c.continue} · {selected.length} {c.picked}
        </ActionButton>
      </div>
    </div>
  );
}
