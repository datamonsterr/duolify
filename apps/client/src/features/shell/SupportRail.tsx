import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { StatIcon } from "../design/StatIcon";
import { useUiPreferences } from "../design/localization/Preferences";
import { trackNavigation } from "../../lib/analytics";
import {
  useDailyProgress,
  useLeague,
  useStreak,
  useWallet,
  type Progress,
  type Streak,
} from "./learnerReads";
import type { WalletResponse } from "../credits/types";

const DASH = "–";

function Chip({
  to,
  name,
  icon,
  label,
  className = "",
  tour,
  children,
}: {
  to: "/streak" | "/credits";
  name: "streak" | "credits";
  icon: "flame" | "gem" | "bolt";
  label: string;
  className?: string;
  /** Onboarding tour anchor (tour.ts); only where no sidebar link carries it. */
  tour?: "credits";
  children: ReactNode;
}) {
  return (
    <Link
      className={`stat stat-${icon} ${className}`.trim()}
      to={to}
      aria-label={label}
      title={label}
      data-tour={tour}
      onClick={() => trackNavigation(name)}
    >
      <StatIcon name={icon} />
      <b>{children}</b>
    </Link>
  );
}

type Read<T> = { data?: T };

/**
 * C3 stats row, presentational: the caller reads once and passes the values, so a route never
 * reads an endpoint twice. `xp` is omitted when the goal chip is off. `labelled` prints the
 * spoken label ("4 day streak") as visible text (the rail head); the header keeps icon and number.
 */
function StatsRow({
  streak,
  wallet,
  xp,
  labelled = false,
  tour = false,
}: {
  streak: Read<Streak>;
  wallet: Read<WalletResponse>;
  xp?: Read<Progress>;
  labelled?: boolean;
  tour?: boolean;
}) {
  const { t, number } = useUiPreferences();
  const streakLabel = streak.data
    ? t("shell.stat_streak", { count: number(streak.data.current_days) })
    : `${t("nav.streak")} ${DASH}`;
  const creditsLabel = wallet.data
    ? t("shell.stat_credits", { count: number(wallet.data.available) })
    : `${t("nav.credits")} ${DASH}`;
  return (
    <div
      role="group"
      className={`header-stats${labelled ? " labelled" : ""}`}
      aria-label={t("shell.progress")}
    >
      <Chip to="/streak" name="streak" icon="flame" label={streakLabel}>
        {streak.data
          ? labelled
            ? streakLabel
            : number(streak.data.current_days)
          : DASH}
      </Chip>
      {xp && (
        <Chip
          to="/streak"
          name="streak"
          icon="bolt"
          className="stat-goal"
          label={
            xp.data
              ? t("shell.stat_xp", {
                  done: number(xp.data.daily_xp),
                  goal: number(xp.data.daily_goal),
                })
              : `${t("shell.stat_xp_none")} ${DASH}`
          }
        >
          {xp.data
            ? `${number(xp.data.daily_xp)} / ${number(xp.data.daily_goal)}`
            : DASH}
        </Chip>
      )}
      <Chip
        to="/credits"
        name="credits"
        icon="gem"
        label={creditsLabel}
        tour={tour ? "credits" : undefined}
      >
        {wallet.data
          ? labelled
            ? creditsLabel
            : number(wallet.data.available)
          : DASH}
      </Chip>
    </div>
  );
}

/**
 * Header stats (below 75rem): streak, daily goal and credits as icon-and-number links with a
 * spoken label. The credits chip carries the onboarding tour's credits anchor on phone and tablet.
 */
export function HeaderStats({
  revision,
  goal = true,
}: {
  revision: string;
  goal?: boolean;
}) {
  const streak = useStreak(revision);
  const wallet = useWallet(revision);
  // The rules of hooks forbid a conditional call, so the goal read lives in its own component.
  return goal ? (
    <HeaderStatsWithGoal revision={revision} streak={streak} wallet={wallet} />
  ) : (
    <StatsRow streak={streak} wallet={wallet} tour />
  );
}

function HeaderStatsWithGoal({
  revision,
  streak,
  wallet,
}: {
  revision: string;
  streak: Read<Streak>;
  wallet: Read<WalletResponse>;
}) {
  const xp = useDailyProgress(revision);
  return <StatsRow streak={streak} wallet={wallet} xp={xp} tour />;
}

function Card({
  to,
  name,
  title,
  children,
}: {
  to: "/streak" | "/credits" | "/leagues";
  name: "streak" | "credits" | "leagues";
  title: string;
  children: ReactNode;
}) {
  return (
    <Link className="rail-card" to={to} onClick={() => trackNavigation(name)}>
      <strong>{title}</strong>
      {children}
    </Link>
  );
}

type DateFormat = ReturnType<typeof useUiPreferences>["date"];
/** Wall-clock time in the active UI locale; a dash when the zone is unknown. */
function clock(date: DateFormat, value: Date, timeZone: string) {
  try {
    return date(value, timeZone, { hour: "2-digit", minute: "2-digit" });
  } catch {
    return DASH;
  }
}

/**
 * N2 support rail (280px, from 75rem): the single home for streak, daily goal, streak freezes,
 * credits and league. Every card links to its route. When a read fails the last values stay and
 * the rail says when they are from; before any read they show a dash.
 */
export function SupportRail({ revision }: { revision: string }) {
  const { t, number, date } = useUiPreferences();
  const streak = useStreak(revision);
  const wallet = useWallet(revision);
  const xp = useDailyProgress(revision);
  const league = useLeague(revision);
  const reads = [streak, wallet, xp, league];
  const offline = reads.some((read) => read.failed && read.at);
  const oldest = reads
    .flatMap((read) => (read.at ? [read.at] : []))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  const freezes = streak.data?.freezes;
  const daily = wallet.data?.daily_free;
  const self = league.data?.self;
  return (
    <aside className="support-rail" aria-label={t("shell.progress")}>
      <StatsRow streak={streak} wallet={wallet} labelled />
      <Card to="/streak" name="streak" title={t("shell.goal")}>
        <span className="rail-value">
          {xp.data
            ? t("shell.goal_xp", {
                done: number(xp.data.daily_xp),
                goal: number(xp.data.daily_goal),
              })
            : DASH}
        </span>
        <progress
          className="support-progress"
          value={xp.data ? Math.min(xp.data.daily_xp, xp.data.daily_goal) : 0}
          max={xp.data?.daily_goal || 1}
          aria-hidden="true"
        />
      </Card>
      {freezes && (
        <Card to="/streak" name="streak" title={t("shell.freezes")}>
          <span className="muted">
            {t("shell.freezes_held", {
              held: number(freezes.held),
              cap: number(freezes.cap),
            })}
          </span>
        </Card>
      )}
      <Card to="/credits" name="credits" title={t("nav.credits")}>
        <span className="muted">
          {daily
            ? t("shell.credits_daily", {
                available: number(daily.available),
                granted: number(daily.granted),
                time: clock(date, new Date(daily.resets_at), daily.timezone),
              })
            : DASH}
        </span>
      </Card>
      <Card to="/leagues" name="leagues" title={t("shell.league")}>
        {self && league.data?.league ? (
          <>
            <span className="rail-value">
              {t("shell.league_rank", {
                name: league.data.league.name,
                rank: number(self.rank),
              })}
            </span>
            <span className="muted">
              {t("shell.league_xp", { xp: number(self.weekly_xp) })}
            </span>
          </>
        ) : (
          <span className="muted">
            {league.data ? t("shell.league_none") : DASH}
          </span>
        )}
      </Card>
      {offline && oldest && (
        <p className="muted rail-offline" role="status">
          {t("shell.offline_as_of", {
            time: clock(
              date,
              oldest,
              Intl.DateTimeFormat().resolvedOptions().timeZone,
            ),
          })}
        </p>
      )}
    </aside>
  );
}
