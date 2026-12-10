import { useQuery } from "@tanstack/react-query";
import { AppLink } from "../../lib/navigation";
import { useRetentionReviewEnabled } from "../../lib/features";
import { session } from "../accounts/session";
import { useUiPreferences } from "../design/localization/Preferences";
import "./review-entry.css";

export function ReviewEntry({ owner }: { owner: string }) {
  const enabled = useRetentionReviewEnabled();
  const { t } = useUiPreferences();
  const { data } = useQuery({
    queryKey: ["review-due", owner],
    queryFn: async () => {
      try {
        return await session.request<{ due_count?: number }>("/v1/review/due");
      } catch {
        return { due_count: 0 };
      }
    },
    enabled: enabled && Boolean(owner),
    staleTime: 30000,
    retry: false,
  });

  const dueCount = typeof data?.due_count === "number" ? data.due_count : 0;
  if (!enabled || dueCount < 1) {
    return null;
  }

  return (
    <section
      className="review-home-card"
      aria-label={t("daily_review.home_title")}
    >
      <div className="review-home-meta">
        <h2>{t("daily_review.home_title")}</h2>
        <p>{t("daily_review.home_due", { count: dueCount })}</p>
      </div>
      <AppLink className="btn sec" href="/review">
        {t("daily_review.home_start")}
      </AppLink>
    </section>
  );
}
