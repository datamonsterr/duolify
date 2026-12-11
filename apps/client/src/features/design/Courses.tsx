import { useId, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { trackControl } from "../../lib/analytics";
import { useShellSession } from "../shell/ShellSession";
import "./courses.css";
import { Button } from "./Button";
import { CourseCard } from "./CourseCard";
import { AppLink } from "../../lib/navigation";
import { ExampleCourses } from "./ExampleCourses";
import { Mascot } from "../../components/mascot";
import { StatIcon } from "./StatIcon";
import { OverflowMenu, PageHeader } from "./layout";
import { MarketplaceLink } from "../shell/MarketplaceLink";
import { useUiPreferences } from "./localization/Preferences";

function subscribeOnline(notify: () => void) {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
}

export function Courses({
  surface = "courses",
}: {
  surface?: "courses" | "learn_empty";
}) {
  const online = useSyncExternalStore(
    subscribeOnline,
    () => window.navigator.onLine,
    () => true,
  );
  const { t } = useUiPreferences();
  const panelId = useId();
  const [tab, setTab] = useState<"mine" | "discover">("mine");
  const [search, setSearch] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const shell = useShellSession();
  const { data, isPending, isError, isFetching, dataUpdatedAt, refetch } =
    useQuery({
      queryKey: ["courses"],
      queryFn: () => api.courses(),
      retry: false,
    });
  const sessionActiveId = shell.courseId();
  const activeCourseId =
    sessionActiveId && data?.some((c) => c.id === sessionActiveId)
      ? sessionActiveId
      : data?.active_course_id || (data && data.length > 0 ? data[0].id : "");
  const filtered = data?.filter((course) =>
    `${course.title} ${course.description}`
      .toLocaleLowerCase()
      .includes(search.toLocaleLowerCase().trim()),
  );
  const clearSearch = () => {
    trackControl("clear_search");
    setSearch("");
    searchInput.current?.focus();
  };
  const enrolled = data?.length ?? 0;
  const empty = tab === "mine" && data?.length === 0;
  const refresh = isError ? t("courses.retry") : t("courses.refresh");
  return (
    <section aria-labelledby="courses-heading" className="courses-page">
      <PageHeader
        className="courses-header"
        title={t("nav.courses")}
        headingProps={{ id: "courses-heading" }}
        action={
          <AppLink
            className="duo-button primary"
            data-action-level="primary"
            href="/courses/create"
          >
            {t("courses.create")}
          </AppLink>
        }
        overflow={
          <OverflowMenu
            items={[
              <button
                key="refresh"
                type="button"
                aria-busy={(isFetching && !!data) || undefined}
                aria-disabled={!online || isFetching || undefined}
                onClick={() => {
                  trackControl(isError ? "retry_courses" : "refresh_courses");
                  void refetch();
                }}
              >
                <StatIcon name="refresh" /> {refresh}
              </button>,
            ]}
          />
        }
      />
      <MarketplaceLink />
      <div
        className="course-tabs"
        role="tablist"
        aria-label={t("courses.collections")}
      >
        {(["mine", "discover"] as const).map((item) => (
          <button
            className={`course-tab${tab === item ? " selected" : ""}`}
            type="button"
            role="tab"
            id={`${panelId}-${item}`}
            key={item}
            aria-controls={panelId}
            aria-selected={tab === item}
            tabIndex={tab === item ? 0 : -1}
            onClick={() => setTab(item)}
            onKeyDown={(event) => {
              const target =
                event.key === "Home"
                  ? "mine"
                  : event.key === "End"
                    ? "discover"
                    : ["ArrowLeft", "ArrowRight"].includes(event.key)
                      ? item === "mine"
                        ? "discover"
                        : "mine"
                      : undefined;
              if (!target) return;
              event.preventDefault();
              setTab(target);
              document.getElementById(`${panelId}-${target}`)?.focus();
            }}
          >
            {t(item === "mine" ? "courses.mine_tab" : "courses.discover_tab")}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={panelId} aria-labelledby={`${panelId}-${tab}`}>
        {tab === "mine" && !empty && (
          <input
            ref={searchInput}
            className="courses-search"
            type="search"
            aria-label={t("courses.search")}
            placeholder={t("courses.search")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
        {!online && (
          <p role="status" className="feedback badge-warning">
            Offline
            {dataUpdatedAt > 0
              ? ` · as of ${new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(dataUpdatedAt)}`
              : ""}
            .{" "}
            {data
              ? "Showing the last loaded course list."
              : "Connect to load your courses."}
          </p>
        )}
        {isError && (
          <div className="feedback badge-danger" role="alert">
            <strong>Could not load courses.</strong>
            <p>
              Check your connection and try again.
              {data ? " Your last loaded courses are still shown." : ""}
            </p>
          </div>
        )}
        {tab === "mine" && search && filtered?.length !== 0 && (
          <Button variant="secondary" onClick={clearSearch}>
            Clear search
          </Button>
        )}
        {isPending && online && !isError && (
          <div aria-busy="true" className="course-loading">
            <p role="status">Loading your courses…</p>
            <div className="course-grid" aria-hidden="true">
              {[0, 1].map((item) => (
                <div className="course-skeleton" key={item}>
                  <span className="skeleton-tile" />
                  <span className="skeleton-line skeleton-line-title" />
                  <span className="skeleton-line skeleton-line-meta" />
                </div>
              ))}
            </div>
          </div>
        )}
        {empty && (
          <div className="course-empty courses-empty-intro card">
            <Mascot size={56} label="Buo" />
            <div>
              <h2>What would you like to keep learning?</h2>
              <p>{t("courses.empty_hint")}</p>
            </div>
          </div>
        )}
        {tab === "discover" && data && (
          <AppLink href="/marketplace" className="duo-button secondary">
            {t("courses.browse")}
          </AppLink>
        )}
        {data && (empty || (tab === "discover" && enrolled > 0)) && (
          <ExampleCourses
            surface={surface}
            showEmpty={tab === "discover"}
            enrolledSlugs={data.flatMap((c) =>
              c.example_slug ? [c.example_slug] : [],
            )}
          />
        )}
        {tab === "mine" && enrolled > 0 && (
          <>
            <p role="status" className="guided-sr-only">
              {filtered?.length} courses found
            </p>
            {filtered?.length === 0 && (
              <div className="course-empty card">
                <h2>No courses found</h2>
                <p>
                  Try another search or clear your search to see your courses.
                </p>
                <Button variant="secondary" onClick={clearSearch}>
                  Clear search
                </Button>
              </div>
            )}
            <div className="course-grid">
              {filtered?.map((course) => (
                <CourseCard
                  key={course.id}
                  course={course}
                  current={course.id === activeCourseId}
                  onRemove={async (id) => {
                    await api.deleteCourse(id);
                    await refetch();
                  }}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
