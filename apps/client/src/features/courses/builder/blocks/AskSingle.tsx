import { useState } from "react";
import { actionFor, copyFor, Icon, type Props } from "./shared";
export function AskSingle(props: Props<"ask.single">) {
  const { block } = props;
  const p = block.payload;
  const c = copyFor(props);
  const [selected, setSelected] = useState<string | undefined>(
    props.selectedId,
  );
  const [other, setOther] = useState(false);
  const [text, setText] = useState("");
  const action = actionFor(block, "answer");
  const disabled = props.disabled || !props.onAction || !action;
  return (
    <div className="bb-card">
      <div className="bb-label" dir="auto">
        {p.prompt}
      </div>
      <div className="bb-options" role="group" aria-label={p.prompt}>
        {p.options.map((option) => (
          <button
            type="button"
            className="bb-choice"
            key={option.id}
            aria-pressed={!other && selected === option.id}
            disabled={disabled}
            onClick={() => {
              setOther(false);
              setSelected(option.id);
              if (action) props.onAction?.(action, option.id);
            }}
          >
            {option.label}
          </button>
        ))}
        {p.allow_other && (
          <button
            type="button"
            className="bb-choice"
            aria-pressed={other}
            disabled={disabled}
            onClick={() => setOther(true)}
          >
            <Icon name="plus" small />
            {c.other}
          </button>
        )}
      </div>
      {other && (
        <form
          className="bb-options"
          onSubmit={(event) => {
            event.preventDefault();
            if (!disabled && text.trim() && action)
              props.onAction?.(action, { other: text.trim() });
          }}
        >
          <input
            autoFocus
            dir="auto"
            aria-label={c.other}
            value={text}
            maxLength={500}
            onChange={(event) => setText(event.target.value)}
            disabled={disabled}
          />
          <button
            className="bb-button"
            type="submit"
            disabled={disabled || !text.trim()}
          >
            {c.continue}
          </button>
        </form>
      )}
    </div>
  );
}
