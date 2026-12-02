import { useState } from "react";
import { actionFor, copyFor, Icon, labelFor, type Props } from "./shared";
export function AskCharacter(props: Props<"ask.character">) {
  const { block } = props;
  const p = block.payload;
  const c = copyFor(props);
  const select = actionFor(block, "select_character");
  const create = actionFor(block, "create_character");
  const [creating, setCreating] = useState(false);
  const createAction = () => {
    if (props.disabled) return;
    setCreating(true);
    if (create && !props.disabled) props.onAction?.(create, undefined);
  };
  return (
    <div className="bb-character-picker">
      <div className="bb-characters">
        {p.character_refs.map((ref) => (
          <button
            type="button"
            className="bb-character"
            key={ref.id}
            aria-pressed={p.selected_id === ref.id}
            disabled={props.disabled || !props.onAction || !select}
            onClick={() => {
              if (select) props.onAction?.(select, ref.id);
            }}
          >
            {props.renderCharacter?.(ref) ?? (
              <>
                <span className="bb-face bb-credit">
                  {labelFor(props, ref.id).slice(0, 1)}
                </span>
                <b>{labelFor(props, ref.id)}</b>
              </>
            )}
          </button>
        ))}
        {create && (
          <button
            type="button"
            className="bb-character"
            disabled={props.disabled || !props.onAction}
            onClick={createAction}
          >
            <span className="bb-face bb-info">
              <Icon name="plus" />
            </span>
            <b>{c.create}</b>
            <span>{c.free}</span>
          </button>
        )}
        <button
          type="button"
          className="bb-character"
          aria-pressed={p.selected_id === null}
          disabled={props.disabled || !props.onAction || !select}
          onClick={() => {
            if (select) props.onAction?.(select, null);
          }}
        >
          <span className="bb-face">–</span>
          <b>{c.none}</b>
          <span>{c.narration}</span>
        </button>
      </div>
      {p.has_more && <small>{c.moreCharacters}</small>}
      {create &&
        creating &&
        props.renderCreateCharacter?.(() => setCreating(false))}
    </div>
  );
}
