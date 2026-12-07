import { useEffect, useState } from "react";
import { session } from "../accounts/session";
import type { WalletResponse } from "../credits/types";

export type Streak = {
  current_days: number;
  today_done: boolean;
  freezes?: { held: number; cap: number };
};

/**
 * Reads `path` once per navigation (the shell outlives routes), from the same endpoints the
 * Credits page (/v1/me/credits) and the streak panel (/v1/gamification/streak) use.
 */
export function useLearnerRead<T>(
  path: string,
  revision: string,
  valid: (data: unknown) => data is T,
) {
  const [state, setState] = useState<{
    data?: T;
    failed: boolean;
    /** When `data` was read, so an offline rail can say how old it is. */
    at?: Date;
  }>({ failed: false });
  useEffect(() => {
    let active = true;
    session
      .request<unknown>(path)
      .then((data) => {
        if (!valid(data)) throw new Error("unexpected response");
        if (active) setState({ data, failed: false, at: new Date() });
      })
      .catch(() => active && setState((s) => ({ ...s, failed: true })));
    return () => {
      active = false;
    };
    // `valid` is a module-level guard; it never changes between renders.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, revision]);
  return state;
}

const isNumber = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value);
const record = (data: unknown) =>
  typeof data === "object" && data !== null
    ? (data as Record<string, unknown>)
    : {};
function isWallet(data: unknown): data is WalletResponse {
  const wallet = record(data);
  return (
    isNumber(wallet.available) &&
    isNumber(wallet.purchased) &&
    isNumber(record(wallet.daily_free).available)
  );
}
function isStreak(data: unknown): data is Streak {
  const streak = record(data);
  return (
    isNumber(streak.current_days) && typeof streak.today_done === "boolean"
  );
}

export function useWallet(revision: string) {
  return useLearnerRead("/v1/me/credits", revision, isWallet);
}

export function useStreak(revision: string) {
  return useLearnerRead("/v1/gamification/streak", revision, isStreak);
}

export type Progress = { daily_xp: number; daily_goal: number };
function isProgress(data: unknown): data is Progress {
  const progress = record(data);
  return isNumber(progress.daily_xp) && isNumber(progress.daily_goal);
}
export function useDailyProgress(revision: string) {
  return useLearnerRead("/v1/gamification", revision, isProgress);
}

/** The slice of GET /v1/gamification/league the rail shows. */
export type LeagueSummary = {
  state: "active" | "not_joined";
  league?: { name: string };
  self?: { rank: number; weekly_xp: number };
};
function isLeague(data: unknown): data is LeagueSummary {
  const league = record(data);
  return league.state === "active" || league.state === "not_joined";
}
export function useLeague(revision: string) {
  return useLearnerRead("/v1/gamification/league", revision, isLeague);
}
