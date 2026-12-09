import { invalidateCourseList } from "../../lib/courseQueries";
import { useEffect, useState } from "react";
import { Button } from "../design/Button";
import { session } from "../accounts/session";
import { secureStore } from "../accounts/secure-store";
import { quoteAPI } from "../pricing/quotes";
import { trackCourseRecovery, trackQuoteShown } from "../../lib/analytics";
import type { ConfirmedOutline } from "./outline";
import { AppLink, navigateTo } from "../../lib/navigation";
import { useUiPreferences } from "../design/localization/Preferences";

type Terms = {
  id: string;
  content_ceiling: number;
  audio_ceiling: number;
  pricing_version: string;
  expires_at: string;
};
type Creation = { id: string; state: string; course_id: string };
interface CreationService {
  quote(snapshot: ConfirmedOutline): Promise<Terms>;
  wallet(): Promise<{
    check_in?: number;
    purchased: number;
    subscription: number;
    unverified?: boolean;
  }>;
  accept(id: string): Promise<unknown>;
  create(snapshot: ConfirmedOutline, quoteID: string): Promise<Creation>;
  get(id: string): Promise<Creation>;
  watch(
    id: string,
    onStage: (stage: Creation) => void,
    signal: AbortSignal,
  ): Promise<void>;
}
const input = (s: ConfirmedOutline) => ({
  draft_id: s.draft_id,
  expected_revision: s.revision,
});
const creationAPI: CreationService = {
  quote: (s) => session.request("/v1/course-creations/quote", "POST", input(s)),
  wallet: () => session.request("/v1/me/credits"),
  accept: quoteAPI.accept,
  create: (s, quoteID) =>
    session.request("/v1/course-creations", "POST", {
      ...input(s),
      quote_id: quoteID,
    }),
  get: (id) =>
    session.request(`/v1/course-creations/${encodeURIComponent(id)}`),
  async watch(id, onStage, signal) {
    const tokens = await secureStore.read();
    const response = await fetch(
      `${import.meta.env.VITE_API_URL ?? "http://localhost:8080"}/v1/course-creations/${encodeURIComponent(id)}/events`,
      {
        headers: { Authorization: `Bearer ${tokens?.access_token ?? ""}` },
        signal,
      },
    );
    if (!response.ok || !response.body) throw new Error("Status unavailable");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let end;
        while ((end = buffer.indexOf("\n\n")) >= 0) {
          const event = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = event
            .split("\n")
            .find((line) => line.startsWith("data: "));
          if (data) onStage(JSON.parse(data.slice(6)) as Creation);
        }
      }
    } finally {
      await reader.cancel();
    }
  },
};
export function CourseCreate({
  snapshot,
  onBack,
  service = creationAPI,
  onEnrolled = (id) => {
    invalidateCourseList();
    navigateTo(`/course/${encodeURIComponent(id)}`);
  },
}: {
  snapshot: ConfirmedOutline;
  onBack: () => void;
  service?: CreationService;
  onEnrolled?: (id: string) => void;
}) {
  const { t, number, preferences } = useUiPreferences();
  const key = `course-creation:${session.current()?.id ?? "anonymous"}:${snapshot.draft_id}:${snapshot.revision}`;
  const [terms, setTerms] = useState<Terms>();
  const [balance, setBalance] = useState<number>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [job, setJob] = useState<Creation>();
  const [recovery, setRecovery] = useState(() => sessionStorage.getItem(key));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (terms && !job)
      trackQuoteShown({
        quote_id: terms.id,
        feature: "outline",
        pricing_version: terms.pricing_version,
      });
  }, [terms, job]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (recovery?.startsWith("job:") && !job) {
      let cancelled = false;
      void service.get(recovery.slice(4)).then(
        (res) => {
          if (!cancelled) setJob(res);
        },
        () => {},
      );
      return () => {
        cancelled = true;
      };
    }
  }, [recovery, service, job]);
  useEffect(() => {
    if (!job || job.state === "failed" || job.state === "enrolled") return;
    const controller = new AbortController();
    void service.watch(job.id, setJob, controller.signal).catch(() => {
      if (!controller.signal.aborted)
        setError(t("outline.create_connection_lost"));
    });
    return () => controller.abort();
  }, [job, service, t]);
  useEffect(() => {
    if (job?.state === "enrolled" && job.course_id) {
      sessionStorage.removeItem(key);
      onEnrolled(job.course_id);
    }
  }, [job, key, onEnrolled]);
  const expired = !!terms && new Date(terms.expires_at).getTime() <= now;
  async function review() {
    setBusy(true);
    setError("");
    try {
      const [q, w] = await Promise.all([
        service.quote(snapshot),
        service.wallet(),
      ]);
      setTerms(q);
      setBalance(
        w.unverified
          ? undefined
          : (w.check_in ?? 0) + w.purchased + w.subscription,
      );
    } catch {
      setError(t("outline.create_cost_unavailable"));
    } finally {
      setBusy(false);
    }
  }
  async function create() {
    if (
      !terms ||
      expired ||
      busy ||
      balance === undefined ||
      balance < terms.content_ceiling
    )
      return;
    setBusy(true);
    setError("");
    try {
      await service.accept(terms.id);
      // Keep the quote on ambiguous network failure; resubmit only the same immutable intent.
      sessionStorage.setItem(key, `quote:${terms.id}`);
      setRecovery(`quote:${terms.id}`);
      const next = await service.create(snapshot, terms.id);
      sessionStorage.setItem(key, `job:${next.id}`);
      setRecovery(`job:${next.id}`);
      setJob(next);
    } catch {
      setError(t("outline.create_unavailable"));
    } finally {
      setBusy(false);
    }
  }
  async function resume() {
    if (!recovery || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = recovery.startsWith("job:")
        ? await service.get(recovery.slice(4))
        : await service.create(snapshot, recovery.slice(6));
      sessionStorage.setItem(key, `job:${next.id}`);
      setRecovery(`job:${next.id}`);
      setJob(next);
    } catch {
      setError(t("outline.create_status_unavailable"));
    } finally {
      setBusy(false);
    }
  }
  function handleTryAgain() {
    trackCourseRecovery("course_create", "retry", "terminal_failure");
    sessionStorage.removeItem(key);
    setRecovery(null);
    setJob(undefined);
    setTerms(undefined);
    setError("");
  }
  return (
    <section
      className="course-create"
      aria-label={`${t("outline.create_title")} ${t("outline.create_title_suffix")}`}
    >
      <h2>
        {t("outline.create_title")} {t("outline.create_title_suffix")}
      </h2>
      <p role="status">{t("outline.create_confirmed")}</p>
      <p>
        {t("outline.create_revision_confirmed")}{" "}
        {t("outline.create_revision", {
          revision: snapshot.revision,
          count: snapshot.outline.length,
        })}
      </p>
      <p>{t("outline.create_lesson_note")}</p>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">{t("outline.create_preparing")}</p>}
      {job && job.state !== "failed" && (
        <p role="status">
          {job.state === "enrolled"
            ? t("outline.create_ready")
            : job.state === "validated"
              ? t("outline.create_saving")
              : t("outline.create_preparing")}
        </p>
      )}
      {job?.state === "failed" && (
        <div role="alert" className="course-create-failure-banner">
          <h3>{t("outline.create_failed")}</h3>
          <p>
            {t("outline.create_released", {
              count: number(terms?.content_ceiling ?? 55),
            })}
          </p>
          <Button onClick={handleTryAgain}>{t("outline.create_retry")}</Button>
        </div>
      )}
      {terms && !job && (
        <div aria-live="polite">
          <h3>
            {t("outline.create_reserve", {
              count: number(terms.content_ceiling),
            })}
          </h3>
          <p>
            {t("outline.create_content", {
              count: number(terms.content_ceiling),
              audio: number(terms.audio_ceiling ?? 0),
            })}
          </p>
          <p>
            {t("outline.create_terms", {
              count: number(terms.content_ceiling),
              version: terms.pricing_version,
            })}
          </p>
          <p>
            {t("outline.create_balance", {
              balance:
                balance === undefined
                  ? t("outline.create_balance_unavailable")
                  : number(balance),
            })}
            {balance !== undefined &&
              t("outline.create_balance_after", {
                balance: number(Math.max(0, balance - terms.content_ceiling)),
              })}
          </p>
          <p>
            {t("outline.create_expires", {
              date: new Date(terms.expires_at).toLocaleString(
                preferences.locale,
              ),
            })}
          </p>
          {expired && <p role="alert">{t("outline.create_expired")}</p>}
          {balance !== undefined && balance < terms.content_ceiling && (
            <p role="alert">{t("outline.create_insufficient")}</p>
          )}
          <Button
            aria-label={t("outline.create_button_accessible", {
              count: number(terms.content_ceiling),
            })}
            disabled={
              busy ||
              expired ||
              !!recovery ||
              balance === undefined ||
              balance < terms.content_ceiling
            }
            onClick={() => void create()}
          >
            {t("outline.create_button", {
              count: number(terms.content_ceiling),
            })}
          </Button>
        </div>
      )}
      {!recovery && !job && (
        <Button disabled={busy} onClick={() => void review()}>
          {t("outline.create_review")}
        </Button>
      )}
      {recovery && job?.state !== "failed" && (
        <Button disabled={busy} onClick={() => void resume()}>
          {t("outline.create_resume")}
        </Button>
      )}
      {(error || terms) && (
        <AppLink href="/credits">{t("outline.create_credits")}</AppLink>
      )}
      <Button
        variant="quiet"
        disabled={busy || (!!job && job.state !== "failed")}
        onClick={onBack}
      >
        {t("outline.create_back")}
      </Button>
    </section>
  );
}
