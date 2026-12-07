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
} from "./learnerReads";

const DASH = "–";

function Chip({
  to,
  name,
  icon,
  label,
  className = "",
  children,
}: {
  to: "/streak" | "/credits";
  name: "streak" | "credits";
  icon: "flame" | "gem" | "bolt";
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Link
      className={`stat stat-${icon} ${className}`.trim()}
      to={to}
      aria-label={label}
      title={label}
      onClick={() => trackNavigation(name)}
    >
      <StatIcon name={icon} />
      <b>{children}</b>
    </Link>
  );
}

/**
 * C3 header stats: streak, daily goal and credits as icon-and-number links with a spoken label.
 * The shell shows these in the header below 75rem and as the rail's first row from 75rem, never both.
 */
export function HeaderStats({
  revision,
  goal = true,
}: {
  revision: string;
  goal?: boolean;
}) {
  const { t, number } = useUiPreferences();
  const { data: streak } = useStreak(revision);
  const { data: wallet } = useWallet(revision);
  const { data: xp } = useDailyProgress(revision);
  return (
    <div role="group" className="header-stats" aria-label={t("shell.progress")}>
      <Chip
        to="/streak"
        name="streak"
        icon="flame"
        label={
          streak
            ? t("shell.stat_streak", { count: number(streak.current_days) })
            : `${t("nav.streak")} ${DASH}`
        }
      >
        {streak ? number(streak.current_days) : DASH}
      </Chip>
      {goal && (
        <Chip
          to="/streak"
          name="streak"
          icon="bolt"
          className="stat-goal"
          label={
            xp
              ? t("shell.stat_xp", {
                  done: number(xp.daily_xp),
                  goal: number(xp.daily_goal),
                })
              : `${t("shell.stat_xp_none")} ${DASH}`
          }
        >
          {xp ? `${number(xp.daily_xp)} / ${number(xp.daily_goal)}` : DASH}
        </Chip>
      )}
      <Chip
        to="/credits"
        name="credits"
        icon="gem"
        label={
          wallet
            ? t("shell.stat_credits", { count: number(wallet.available) })
            : `${t("nav.credits")} ${DASH}`
        }
      >
        {wallet ? number(wallet.available) : DASH}
      </Chip>
    </div>
  );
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

function resetTime(resetsAt: string, timeZone: string) {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(new Date(resetsAt));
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
  const { t, number } = useUiPreferences();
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
      <HeaderStats revision={revision} goal={false} />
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
                time: resetTime(daily.resets_at, daily.timezone),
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
            time: new Intl.DateTimeFormat(undefined, {
              hour: "2-digit",
              minute: "2-digit",
            }).format(oldest),
          })}
        </p>
      )}
    </aside>
  );
}
