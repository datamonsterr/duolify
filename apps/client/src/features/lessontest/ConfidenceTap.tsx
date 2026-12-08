import { useUiPreferences } from "../design/localization/Preferences";

export type ConfidenceLevel = "sure" | "think_so" | "guess" | "none";

const levels: ReadonlyArray<{
  value: Exclude<ConfidenceLevel, "none">;
  labelKey: "confidence.sure" | "confidence.think_so" | "confidence.guess";
}> = [
  { value: "sure", labelKey: "confidence.sure" },
  { value: "think_so", labelKey: "confidence.think_so" },
  { value: "guess", labelKey: "confidence.guess" },
];

export function ConfidenceTap({
  value,
  onChange,
  disabled = false,
}: {
  value: ConfidenceLevel;
  onChange: (next: ConfidenceLevel) => void;
  disabled?: boolean;
}) {
  const { t } = useUiPreferences();
  return (
    <div className="confidence-wrap">
      <span className="confidence-label">{t("confidence.label")}</span>
      <div
        className="confidence-group"
        role="group"
        aria-label={t("confidence.label")}
      >
        {levels.map((item) => {
          const active = value === item.value;
          return (
            <button
              key={item.value}
              type="button"
              className={`confidence-btn${active ? " active" : ""}`}
              aria-pressed={active}
              disabled={disabled}
              onClick={() => onChange(active ? "none" : item.value)}
            >
              {t(item.labelKey)}
            </button>
          );
        })}
      </div>
    </div>
  );
}
