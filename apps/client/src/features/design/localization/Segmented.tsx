import { useId } from "react";
import { Icon, type IconName } from "../Icon";
import "./preferences.css";

/** A labelled radio group drawn as one segmented control. One tap chooses; arrows move. */
export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly {
    value: T;
    label: string;
    icon?: IconName;
    lang?: string;
  }[];
  /** Undefined when the saved value is none of the options. */
  value: T | undefined;
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  const at = options.findIndex((option) => option.value === value);
  return (
    <>
      <span className="preference-theme-label" id={labelId}>
        {label}
      </span>
      <div
        className="preference-segmented"
        role="radiogroup"
        aria-labelledby={labelId}
        onKeyDown={(event) => {
          const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"];
          if (!keys.includes(event.key)) return;
          event.preventDefault();
          const forward =
            event.key === "ArrowDown" ||
            event.key === (document.dir === "rtl" ? "ArrowLeft" : "ArrowRight");
          const next =
            (Math.max(at, 0) + (forward ? 1 : -1) + options.length) %
            options.length;
          onChange(options[next].value);
          const group = event.currentTarget;
          requestAnimationFrame(() =>
            group.querySelectorAll<HTMLElement>('[role="radio"]')[next].focus(),
          );
        }}
      >
        {options.map((option, index) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            lang={option.lang}
            aria-checked={option.value === value}
            tabIndex={index === Math.max(at, 0) ? 0 : -1}
            onClick={() => onChange(option.value)}
          >
            {option.icon && <Icon name={option.icon} />}
            {option.label}
          </button>
        ))}
      </div>
    </>
  );
}
