import { PageHeader } from "../design/layout";
import { ProfileHub } from "../shell/ProfileHub";
import { useEffect, useLayoutEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { SetupProfile, exportLearnerProfile } from "./LearnerProfile";
import { Button } from "../design/Button";
import { useUiPreferences } from "../design/localization/Preferences";
import { Icon } from "../design/Icon";
import { ModalDialog } from "../design/sheet/ModalDialog";
import { CloseButton } from "../design/sheet/CloseButton";
import { session, type Learner } from "./session";
import { api } from "../../lib/api";
import { profileApi, type ContextFields } from "./learner-context";
import { LearnerContextEditor } from "./LearnerContextEditor";
import { GuidedCourseLevel } from "../guided-chat/GuidedCourseLevel";
import { guidedEnabled } from "../guided-chat/flags";
import { CourseLessonLength } from "../courses/CourseLessonLength";
import { isLessonLength } from "../courses/lessonLength";
import { GuidedProfileEdit } from "./GuidedProfileEdit";
import { CourseLevelOverride } from "../courses/CourseLevelOverride";
import "./profile.css";

const capitalize = (value: string) =>
  value.charAt(0).toUpperCase() + value.slice(1);
const profileKey = ["learner-profile"];

export function AccountProfile() {
  const { t } = useUiPreferences();
  const [learner, setLearner] = useState<Learner | null>(session.current());
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [editField, setEditField] = useState<string | null>();
  const [editingCourse, setEditingCourse] = useState<string>();
  const queryClient = useQueryClient();
  const { data: coursesData, refetch: refetchCourses } = useQuery({
    queryKey: ["courses"],
    queryFn: () => api.courses(),
    retry: false,
  });
  const {
    data: profile,
    isError,
    refetch,
  } = useQuery({
    queryKey: profileKey,
    queryFn: profileApi.read,
    retry: false,
  });

  useEffect(() => {
    let active = true;
    void session
      .load()
      .then((val) => {
        if (active) setLearner(val);
      })
      .catch(() => {
        if (active) setError("Could not read your account. Please retry.");
      });
    return () => {
      active = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (!editField) return;
    document.getElementById(`profile-context-${editField}`)?.focus();
  }, [editField]);

  function closeChat() {
    setChatOpen(false);
    void refetch();
  }

  async function saveProfile(
    action: "save" | "skip",
    fields: Partial<ContextFields>,
  ) {
    const saved = await profileApi.commit(action, fields);
    queryClient.setQueryData(profileKey, saved);
    return saved;
  }
  async function saveCourseLevel(id: string, level: string) {
    await api.setCourseLevel(id, level);
    void refetchCourses();
  }
  const courseToEdit = coursesData?.find(
    (course) => course.id === editingCourse,
  );
  const globalLevel = profile?.level || "beginner";

  return (
    <section className="profile-page" data-learner-id={learner?.id}>
      <PageHeader title={t("nav.profile")} />
      <ProfileHub />
      {learner ? (
        <>
          <header className="profile-identity">
            <span aria-hidden="true">
              {Array.from(learner.display_name)[0]?.toLocaleUpperCase()}
            </span>
            <p>
              Signed in as <strong>{learner.display_name}</strong>
            </p>
          </header>
          <section
            className="profile-card"
            aria-labelledby="profile-summary-title"
          >
            <header className="profile-card-heading">
              <h2 id="profile-summary-title">{t("profile.summary")}</h2>
              <Button variant="secondary" onClick={() => setChatOpen(true)}>
                <Icon name="ask" /> {t("profile.update_chat")}
              </Button>
            </header>
            {profile && (
              <dl className="profile-summary">
                {(
                  [
                    ["goal", t("summary.goal"), profile.goal],
                    [
                      "background",
                      t("profile.field_background"),
                      profile.background,
                    ],
                    [
                      "level",
                      t("profile.field_level"),
                      capitalize(profile.level),
                    ],
                    [
                      "daily_minutes",
                      t("profile.field_time"),
                      [
                        profile.daily_minutes && `${profile.daily_minutes} min`,
                        profile.daily_xp && `${profile.daily_xp} XP`,
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    ],
                    [
                      "time_zone",
                      t("settings.time_zone"),
                      profile.time_zone || learner.time_zone,
                    ],
                  ] as const
                ).map(([field, label, value]) => (
                  <div key={field}>
                    <dt>{label}</dt>
                    <dd>{value || t("profile.unset")}</dd>
                    <button
                      className="profile-edit"
                      data-field={field}
                      type="button"
                      aria-label={`${t("common.edit")} ${label.toLocaleLowerCase()}`}
                      onClick={() => {
                        setEditField(field);
                      }}
                    >
                      {t("common.edit")}
                    </button>
                  </div>
                ))}
              </dl>
            )}
            {isError && (
              <p role="alert">
                Could not read your profile.{" "}
                <Button variant="quiet" onClick={() => void refetch()}>
                  {t("settings.retry_load")}
                </Button>
              </p>
            )}
            {profile && editField !== undefined && (
              <div hidden={!editField} className="profile-form">
                <LearnerContextEditor
                  profile={profile}
                  fieldPrefix="profile-context"
                  onExport={exportLearnerProfile}
                  onCommit={saveProfile}
                />
                <Button
                  variant="quiet"
                  onClick={() => {
                    document
                      .querySelector<HTMLButtonElement>(
                        `.profile-edit[data-field="${editField}"]`,
                      )
                      ?.focus();
                    setEditField(null);
                  }}
                >
                  {t("profile.edit_close")}
                </Button>
              </div>
            )}
          </section>
          {chatOpen && (
            <ModalDialog
              className="profile-chat-sheet"
              aria-labelledby="profile-chat-title"
              onClose={closeChat}
            >
              <header className="profile-card-heading">
                <h2 id="profile-chat-title">{t("profile.chat_title")}</h2>
                <CloseButton
                  label={t("profile.chat_close")}
                  onClick={closeChat}
                />
              </header>
              {profile && guidedEnabled("rest", learner.id) ? (
                <GuidedProfileEdit profile={profile} onCommit={saveProfile} />
              ) : (
                <SetupProfile entry="profile" />
              )}
            </ModalDialog>
          )}
          <section
            className="per-course-levels profile-card"
            aria-labelledby="per-course-level-heading"
          >
            <h2 id="per-course-level-heading">{t("profile.course_level")}</h2>
            {coursesData && coursesData.length > 0 ? (
              <div className="course-levels-list">
                {coursesData.map((course) => (
                  <div key={course.id}>
                    {guidedEnabled("course_level", learner.id) ? (
                      <article className="course-level-override">
                        <h3>{course.title}</h3>
                        <p>
                          {capitalize(course.level_override || globalLevel)}
                          {!course.level_override &&
                            ` · ${t("profile.course_inherited")}`}
                        </p>
                        <button
                          className="profile-edit"
                          type="button"
                          aria-label={`${t("profile.course_edit_for")} ${course.title}`}
                          onClick={() => setEditingCourse(course.id)}
                        >
                          {t("common.edit")}
                        </button>
                      </article>
                    ) : (
                      <CourseLevelOverride
                        courseId={course.id}
                        courseTitle={course.title}
                        levelOverride={course.level_override ?? ""}
                        globalLevel={globalLevel}
                        onSaveLevel={saveCourseLevel}
                      />
                    )}
                    <CourseLessonLength
                      courseId={course.id}
                      lessonLength={
                        isLessonLength(course.lesson_length)
                          ? course.lesson_length
                          : "medium"
                      }
                      onChanged={() => void refetchCourses()}
                    />
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">No enrolled courses yet.</p>
            )}
          </section>
          {courseToEdit && (
            <ModalDialog
              className="profile-chat-sheet"
              aria-labelledby="profile-course-title"
              onClose={() => setEditingCourse(undefined)}
            >
              <header className="profile-card-heading">
                <h2 id="profile-course-title">{t("profile.course_edit")}</h2>
                <CloseButton onClick={() => setEditingCourse(undefined)} />
              </header>
              <GuidedCourseLevel
                courseId={courseToEdit.id}
                courseTitle={courseToEdit.title}
                levelOverride={courseToEdit.level_override ?? ""}
                globalLevel={globalLevel}
                onSaveLevel={saveCourseLevel}
              />
            </ModalDialog>
          )}
          <div className="profile-settings">
            <a className="shell-link" href="/profile/setup">
              Set up learner context
            </a>
            <Button
              variant="quiet"
              pending={pending}
              onClick={() => {
                setPending(true);
                void session
                  .logout()
                  .then(() => location.assign("/sign-in?returning=true"))
                  .catch(() => {
                    setError("Could not sign out. Connect and retry.");
                    setPending(false);
                  });
              }}
            >
              Sign out
            </Button>
          </div>
        </>
      ) : (
        <p role="status">Loading your account…</p>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
