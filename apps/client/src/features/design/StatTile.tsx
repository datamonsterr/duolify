import type { ReactNode } from "react";
import "./stat-tile.css";

export type StatTileTone = "xp" | "streak" | "info";

/** Token pairs [foreground, background] the tile paints; stat-tile.css uses the same tokens. */
export const statTilePairs: Record<
  StatTileTone,
  Record<"band" | "value", [string, string]>
> = {
  xp: { band: ["on-accent", "accent"], value: ["text", "surface"] },
  streak: { band: ["surface", "streak"], value: ["streak", "surface"] },
  info: { band: ["surface", "info"], value: ["info", "surface"] },
};

/** N3 stat tile: a role-colored label band over a large tabular value (XP, streak, topics). */
export function StatTile({
  tone,
  label,
  value,
  icon,
}: {
  tone: StatTileTone;
  label: string;
  value: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="stat-tile" data-stat-tile={tone}>
      <div className="stat-tile-band">{label}</div>
      <div className="stat-tile-value">
        {icon}
        <span>{value}</span>
      </div>
    </div>
  );
}
