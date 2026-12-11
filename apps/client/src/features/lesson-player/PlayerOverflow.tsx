import { useEffect, useId, useRef, useState } from "react";
import { Icon } from "../design/Icon";
import { useUiPreferences } from "../design/localization/Preferences";
import { useEscapeLayer } from "../hotkeys/escape";

export function PlayerOverflow({
  rate,
  speedDisabled,
  onChangeSpeed,
  onVoice,
}: {
  rate: number;
  speedDisabled: boolean;
  onChangeSpeed: () => void;
  onVoice?: () => void;
}) {
  const { t } = useUiPreferences();
  const label = t("player.more_controls");
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
  };

  useEscapeLayer(
    "menu",
    open ? close : undefined,
    undefined,
    () => root.current,
  );
  useEffect(() => {
    if (!open) return;
    const dismissOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismissOutside);
    return () => document.removeEventListener("pointerdown", dismissOutside);
  }, [open]);

  return (
    <div
      ref={root}
      className="player-overflow"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="duo-button quiet player-icon-btn"
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        title={label}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="more" />
      </button>
      <div id={id} className="player-overflow-options" hidden={!open}>
        <button
          type="button"
          className="duo-button quiet"
          aria-label={t("player.speed_value", { rate })}
          disabled={speedDisabled}
          onClick={onChangeSpeed}
        >
          {t("player.speed_tip")} {rate}×
        </button>
        {onVoice && (
          <button
            type="button"
            className="duo-button quiet"
            onClick={() => {
              close();
              onVoice();
            }}
          >
            <Icon name="microphone" />
            {t("player.voice")}
          </button>
        )}
      </div>
    </div>
  );
}
