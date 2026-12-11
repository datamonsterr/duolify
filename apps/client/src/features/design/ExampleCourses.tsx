import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { api, type ExampleSurface } from "../../lib/api";
import { trackExampleCoursesViewed } from "../../lib/analytics";
import { navigateTo } from "../../lib/navigation";
import { Badge } from "./Badge";
import { useUiPreferences } from "./localization/Preferences";
import { Button } from "./Button";

/**
 * "Start with an example": the authored, free example courses. Cards show only what the API
 * lists (title, description, size); enrolling makes a free copy and opens its learn path.
 */
export function ExampleCourses({
  surface,
  enrolledSlugs = [],
  showEmpty = false,
}: {
  surface: ExampleSurface;
  showEmpty?: boolean;
  /** Slugs the learner already has; those cards are not offered again. */
  enrolledSlugs?: string[];
}) {
  const { t, number } = useUiPreferences();
  const { data, isPending, isError, refetch } = useQuery({
    queryKey: ["example-courses"],
    queryFn: () => api.exampleCourses(),
    retry: false,
    staleTime: 5 * 60_000,
  });
  const [pending, setPending] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const offered = (data ?? []).filter((e) => !enrolledSlugs.includes(e.slug));
  const shown = offered.length > 0;
  useEffect(() => {
    if (shown) trackExampleCoursesViewed(surface);
  }, [shown, surface]);
  if (!shown) {
    if (!showEmpty) return null;
    if (isPending) return <p role="status">{t("examples.loading")}</p>;
    if (isError)
      return (
        <div role="alert">
          <p>{t("examples.load_failed")}</p>
          <Button variant="secondary" onClick={() => void refetch()}>
            {t("examples.retry")}
          </Button>
        </div>
      );
    return <p>{t("examples.empty")}</p>;
  }

  async function start(slug: string) {
    setPending(slug);
    setFailed(false);
    try {
      const { course_id } = await api.enrollExample(slug, surface);
      navigateTo(`/course/${encodeURIComponent(course_id)}`);
    } catch {
      setFailed(true);
      setPending(null);
    }
  }

  return (
    <section
      className="example-courses"
      aria-labelledby="example-courses-heading"
    >
      <h2 id="example-courses-heading">{t("examples.title")}</h2>
      <p className="muted">{t("examples.description")}</p>
      {failed && (
        <p role="alert" className="feedback badge-danger">
          {t("examples.start_failed")}
        </p>
      )}
      <div className="course-grid">
        {offered.map((example) => (
          <article
            key={example.slug}
            className="course-card bg-surface rounded-duo-lg"
            aria-labelledby={`example-${example.slug}`}
          >
            <div className="course-card-heading">
              <h3 id={`example-${example.slug}`}>
                <bdi>{example.title}</bdi>
              </h3>
            </div>
            <Badge role="info">{t("examples.badge")}</Badge>
            <p dir="auto">{example.description}</p>
            <span className="muted course-progress-copy">
              {t("examples.duration", {
                lessons: number(example.lessons),
                minutes: number(example.estimated_minutes),
              })}
            </span>
            <Button
              variant="secondary"
              pending={pending === example.slug}
              disabled={pending !== null}
              aria-label={t("examples.start_course", { name: example.title })}
              onClick={() => void start(example.slug)}
            >
              {t("examples.start")}
            </Button>
          </article>
        ))}
      </div>
    </section>
  );
}
