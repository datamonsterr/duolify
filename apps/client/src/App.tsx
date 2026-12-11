import {
  Suspense,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { isTauri } from "@tauri-apps/api/core";
import {
  UiPreferencesProvider,
  useUiPreferences,
} from "./features/design/localization/Preferences";
import { resolveLocale } from "./features/design/localization/messages";
import { AuthError, session } from "./features/accounts/session";
import { sidebarLocale } from "./features/accounts/sidebar-locale";
import {
  isSectionId,
  legacySections,
  markSectionEntry,
} from "./features/accounts/settings-sections";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  api,
  summarizeCourse,
  type Course,
  type CoursesResponse,
} from "./lib/api";
import { registerNavigator, registerPreloader } from "./lib/navigation";
import { useShellSession } from "./features/shell/ShellSession";
import {
  createRootRoute,
  lazyRouteComponent,
  redirect,
  createRoute,
  createRouter,
  RouterProvider,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearch,
  type RouterHistory,
} from "@tanstack/react-router";
import { DailyCheckIn } from "./features/credits/DailyCheckIn";
import { MascotSync } from "./features/accounts/MascotSync";
import { RouteGuard } from "./features/accounts/RouteGuard";
import { courseTreeQuery } from "./features/path/courseTreeQuery";
import { AppShell } from "./features/shell/AppShell";
import { getDownloadedCourses } from "./features/player/library";
import {
  RouteError,
  RoutePending,
  RouteUnavailable,
} from "./features/shell/RouteBoundary";
import { AppLink } from "./lib/navigation";
import { ReviewEntry } from "./features/review/ReviewEntry";
import { VisitorPreferences } from "./features/landing/VisitorPreferences";
// Route chunks load on navigation (or link hover).
const LearnPath = lazyRouteComponent(() => import("./LearnPath"), "LearnPath");
const SignIn = lazyRouteComponent(
  () => import("./features/accounts/SignIn"),
  "SignIn",
);
const ProgressPage = lazyRouteComponent(
  () => import("./features/gamification/DailyGoal"),
  "ProgressPage",
);
const LearningAnalyticsPage = lazyRouteComponent(
  () => import("./features/gamification/LearningAnalytics"),
  "LearningAnalyticsPage",
);
const LeaguePage = lazyRouteComponent(
  () => import("./features/gamification/League"),
  "LeaguePage",
);
const CourseBriefPage = lazyRouteComponent(
  () => import("./features/courses/CourseBrief"),
  "CourseBriefPage",
);
const Sessions = lazyRouteComponent(
  () => import("./features/accounts/Sessions"),
  "Sessions",
);
const SsoBridge = lazyRouteComponent(
  () => import("./features/accounts/SsoBridge"),
  "SsoBridge",
);
const SetupProfile = lazyRouteComponent(
  () => import("./features/accounts/LearnerProfile"),
  "SetupProfile",
);
const AccountProfile = lazyRouteComponent(
  () => import("./features/accounts/AccountProfile"),
  "AccountProfile",
);
const Settings = lazyRouteComponent(
  () => import("./features/accounts/Settings"),
  "Settings",
);
const FriendInvite = lazyRouteComponent(
  () => import("./features/social/FriendInvite"),
  "FriendInvite",
);
const FriendsPage = lazyRouteComponent(
  () => import("./features/social/FriendsPage"),
  "FriendsPage",
);
const CharacterLibrary = lazyRouteComponent(
  () => import("./features/characters/CharacterLibrary"),
  "CharacterLibrary",
);
const CourseCast = lazyRouteComponent(
  () => import("./features/characters/CourseCast"),
  "CourseCast",
);
import { parseArrival } from "./features/lesson-player/arrival";
const LessonPlayer = lazyRouteComponent(
  () => import("./features/lesson-player/LessonPlayer"),
  "LessonPlayer",
);
const LessonTestRoute = lazyRouteComponent(
  () => import("./features/lessontest/LessonTest"),
  "LessonTestRoute",
);
const ReviewSession = lazyRouteComponent(
  () => import("./features/review/ReviewSession"),
  "ReviewSession",
);
const Courses = lazyRouteComponent(
  () => import("./features/design/Courses"),
  "Courses",
);
const PricingView = lazyRouteComponent(
  () => import("./features/pricing/PricingView"),
  "PricingView",
);
const NotesPage = lazyRouteComponent(
  () => import("./features/notes/NotesPage"),
  "NotesPage",
);
const BookmarksPage = lazyRouteComponent(
  () => import("./features/notes/BookmarksPage"),
  "BookmarksPage",
);
const PublicPreviewPage = lazyRouteComponent(
  () => import("./features/sharing/PublicPreviewPage"),
  "PublicPreviewPage",
);
const MarketplacePage = lazyRouteComponent(
  () => import("./features/sharing/MarketplacePage"),
  "MarketplacePage",
);
const MarketCoursePage = lazyRouteComponent(
  () => import("./features/sharing/MarketCoursePage"),
  "MarketCoursePage",
);
const ModeratorQueue = lazyRouteComponent(
  () => import("./features/sharing/ModeratorQueue"),
  "ModeratorQueue",
);
const ModerationNotices = lazyRouteComponent(
  () => import("./features/sharing/ModerationNotices"),
  "ModerationNotices",
);
const BlockedCopy = lazyRouteComponent(
  () => import("./features/sharing/BlockedCopy"),
  "BlockedCopy",
);
// Wrapper routes borrow their page chunk's preload so the router waits for it, not Suspense.
function withPreload<T extends object>(
  wrapper: T,
  page: { preload?: () => Promise<void> | undefined },
): T {
  return Object.assign(wrapper, { preload: () => page.preload?.() });
}
function AccountShell() {
  useEffect(() => {
    window.addEventListener("online", sidebarLocale.retry);
    return () => window.removeEventListener("online", sidebarLocale.retry);
  }, []);
  const locale =
    sidebarLocale.current()?.locale ?? resolveLocale(session.current()?.locale);
  return (
    <UiPreferencesProvider initialPreferences={{ locale }}>
      <AccountLocaleSync />
      <MascotSync />
      <AppShell notice={<DailyCheckIn />} />
    </UiPreferencesProvider>
  );
}
function AccountLocaleSync() {
  const { preferences, update } = useUiPreferences();
  useSyncExternalStore(session.subscribe, session.snapshot);
  const sessionLocale = resolveLocale(session.current()?.locale);
  const previousSessionLocale = useRef(sessionLocale);
  useEffect(() => {
    if (previousSessionLocale.current === sessionLocale) return;
    previousSessionLocale.current = sessionLocale;
    const locale = sidebarLocale.current()?.locale ?? sessionLocale;
    if (preferences.locale !== locale) update({ locale });
  }, [preferences.locale, sessionLocale, update]);
  return null;
}
// Signed-out web visitors see the landing at `/`. Native builds and signed-in Learners do not.
function LandingGate({ children }: { children: ReactNode }) {
  const [out, setOut] = useState<boolean | undefined>(
    session.current() ? false : undefined,
  );
  useEffect(() => {
    if (out === undefined)
      void session.load().then(
        (value) => setOut(!value && !session.expired()),
        () => setOut(false),
      );
  }, [out]);
  return out ? (
    <VisitorPreferences>
      <SignIn landing />
    </VisitorPreferences>
  ) : out === false ? (
    <>{children}</>
  ) : null;
}
function AuthenticatedShell() {
  const path = useLocation({ select: (location) => location.pathname });
  // Sign-in and the anonymous course link preview render without a session.
  if (
    path === "/sign-in" ||
    path === "/sso-bridge" ||
    /^\/c\/[A-Za-z0-9_-]+$/.test(path)
  )
    return (
      <VisitorPreferences>
        <Outlet />
      </VisitorPreferences>
    );
  const guarded = (
    <RouteGuard path={path}>
      <AccountShell />
    </RouteGuard>
  );
  return path === "/" && !isTauri() ? (
    <LandingGate>{guarded}</LandingGate>
  ) : (
    guarded
  );
}
const root = createRootRoute({
  component: AuthenticatedShell,
  pendingComponent: RoutePending,
  errorComponent: RouteError,
  notFoundComponent: RouteUnavailable,
});
function HomeProgressLink() {
  const { t } = useUiPreferences();
  return (
    <AppLink
      className="shell-link home-progress-link"
      data-tour="progress"
      href="/streak"
    >
      {t("onboarding.progress_entry")}
    </AppLink>
  );
}
function IndexRoute() {
  const shell = useShellSession();
  const owner = session.current()?.id ?? "";
  const { t } = useUiPreferences();
  const queryClient = useQueryClient();
  useEffect(() => {
    void LearnPath.preload?.();
  }, []);
  const { data: coursesData, isError: coursesFailed } = useQuery({
    queryKey: ["courses", owner],
    queryFn: async () => {
      try {
        const list = await api.courses({ authenticatedOnly: true });
        // Start the tree fetch now, not after this component re-renders with the list.
        const target = list.some((c) => c.id === shell.courseId())
          ? shell.courseId()
          : list.active_course_id || list[0]?.id;
        if (target)
          void queryClient.prefetchQuery(courseTreeQuery(target, owner));
        return list;
      } catch (err) {
        if (
          err instanceof AuthError ||
          !(err instanceof TypeError || !navigator.onLine)
        )
          throw err;
        const downloaded = Object.values(getDownloadedCourses(owner)).filter(
          (d) => d.courseData,
        );
        if (downloaded.length > 0 && downloaded[0].courseData) {
          const list = downloaded.map((d) =>
            summarizeCourse(d.courseData as Course),
          ) as CoursesResponse;
          list.active_course_id = downloaded[0].courseId;
          return list;
        }
        throw err;
      }
    },
    staleTime: 60000,
    // Run offline too: the default ("online") pauses the query, so the downloaded-course
    // fallback and the error state never render and Learn shows "Loading course…" forever.
    networkMode: "always",
    // Offline with no downloaded course, or signed out: retrying cannot help.
    retry: (failures, err) =>
      failures < 3 &&
      !(err instanceof TypeError) &&
      !(err instanceof AuthError),
  });

  const activeId = shell.courseId();
  let resolvedCourseId = activeId;

  if (coursesData && coursesData.length > 0) {
    const exists = coursesData.some((c) => c.id === activeId);
    if (!exists) {
      resolvedCourseId = coursesData.active_course_id || coursesData[0].id;
    }
  } else if (!resolvedCourseId && coursesData?.active_course_id) {
    resolvedCourseId = coursesData.active_course_id;
  }

  if (resolvedCourseId && resolvedCourseId !== activeId) {
    shell.rememberCourse(resolvedCourseId, false);
  }

  if (!resolvedCourseId) {
    if (coursesData && coursesData.length === 0) {
      return (
        <>
          <HomeProgressLink />
          <Courses surface="learn_empty" />
        </>
      );
    }
    // Course list failed with no offline copy: say so instead of loading forever.
    if (coursesFailed) return <p>{t("path.error")}</p>;
    return <p role="status">Loading course…</p>;
  }

  return (
    <>
      <HomeProgressLink />
      <ReviewEntry owner={owner} />
      <Suspense fallback={<p role="status">{t("path.loading")}</p>}>
        <LearnPath courseId={resolvedCourseId} />
      </Suspense>
    </>
  );
}

const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  component: IndexRoute,
});
const courses = createRoute({
  getParentRoute: () => root,
  path: "/courses",
  component: Courses,
});
const marketplace = createRoute({
  getParentRoute: () => root,
  path: "/marketplace",
  component: MarketplacePage,
});
function MarketCourseRoute() {
  const { courseId } = useParams({ from: "/marketplace/$courseId" });
  return <MarketCoursePage id={courseId} />;
}
const marketplaceCourse = createRoute({
  getParentRoute: () => root,
  path: "/marketplace/$courseId",
  component: withPreload(MarketCourseRoute, MarketCoursePage),
});
const moderation = createRoute({
  getParentRoute: () => root,
  path: "/moderation",
  component: ModeratorQueue,
});
const moderationNotices = createRoute({
  getParentRoute: () => root,
  path: "/moderation/notices",
  component: ModerationNotices,
});
function BlockedCopyRoute() {
  const { courseId } = useParams({ from: "/moderation/blocked/$courseId" });
  return <BlockedCopy courseId={courseId} />;
}
const moderationBlocked = createRoute({
  getParentRoute: () => root,
  path: "/moderation/blocked/$courseId",
  component: withPreload(BlockedCopyRoute, BlockedCopy),
});
const createCourse = createRoute({
  getParentRoute: () => root,
  path: "/courses/create",
  component: CourseBriefPage,
});
function CoursePath() {
  const { courseId } = useParams({ from: "/course/$courseId" });
  return <LearnPath courseId={courseId} />;
}
const course = createRoute({
  getParentRoute: () => root,
  path: "/course/$courseId",
  component: withPreload(CoursePath, LearnPath),
});
function LessonRoute() {
  const { lessonId } = useParams({ from: "/lesson/$lessonId" });
  const { returnTo, slide, t, region } = useSearch({
    from: "/lesson/$lessonId",
  });
  const initialSlide =
    slide !== undefined && !isNaN(parseInt(slide, 10))
      ? parseInt(slide, 10)
      : undefined;
  return (
    <LessonPlayer
      key={`${lessonId}:${slide ?? ""}:${t ?? ""}:${region ?? ""}`}
      lessonId={lessonId}
      returnTo={returnTo}
      targetSlideId={slide}
      initialSlide={initialSlide}
      noteArrival={parseArrival(t, region)}
    />
  );
}
const lesson = createRoute({
  getParentRoute: () => root,
  path: "/lesson/$lessonId",
  validateSearch: (
    search: Record<string, unknown>,
  ): { returnTo?: string; slide?: string; t?: string; region?: string } => ({
    t:
      typeof search.t === "string"
        ? search.t
        : typeof search.t === "number"
          ? String(search.t)
          : undefined,
    region: typeof search.region === "string" ? search.region : undefined,
    returnTo: typeof search.returnTo === "string" ? search.returnTo : undefined,
    slide:
      typeof search.slide === "string"
        ? search.slide
        : typeof search.slide === "number"
          ? String(search.slide)
          : undefined,
  }),
  component: withPreload(LessonRoute, LessonPlayer),
});
const profile = createRoute({
  getParentRoute: () => root,
  path: "/profile",
  component: AccountProfile,
});
const profileSetup = createRoute({
  getParentRoute: () => root,
  path: "/profile/setup",
  component: SetupProfile,
});
const credits = createRoute({
  getParentRoute: () => root,
  path: "/credits",
  component: PricingView,
});
const billing = createRoute({
  getParentRoute: () => root,
  path: "/credits/billing",
  component: () => (
    <section className="pricing">
      <h1>Manage billing with Stripe</h1>
      <p>
        Test billing only. No real subscription, payment, cancellation or plan
        change is made.
      </p>
      <p>
        Live Stripe billing management becomes available after payment setup and
        approval. Issued credits remain available after cancellation. Plan
        changes apply at renewal.
      </p>
      <AppLink href="/credits">Return to your wallet</AppLink>
    </section>
  ),
});
const more = createRoute({
  getParentRoute: () => root,
  path: "/more",
  // More is gone; old links and bookmarks land on Profile and its hub list.
  beforeLoad: () => {
    throw redirect({ to: "/profile", replace: true });
  },
});
const friends = createRoute({
  getParentRoute: () => root,
  path: "/friends",
  component: FriendsPage,
});
const friendInvite = createRoute({
  getParentRoute: () => root,
  path: "/friends/invite/$token",
  component: withPreload(function FriendInviteRoute() {
    const { token } = useParams({ from: "/friends/invite/$token" });
    return <FriendInvite token={token} />;
  }, FriendInvite),
});
const leagues = createRoute({
  getParentRoute: () => root,
  path: "/leagues",
  component: LeaguePage,
});
const notes = createRoute({
  getParentRoute: () => root,
  path: "/notes",
  component: NotesPage,
});
const bookmarks = createRoute({
  getParentRoute: () => root,
  path: "/bookmarks",
  component: BookmarksPage,
});
// One screen for the list and every section, so unsaved drafts survive a tab change.
function SettingsRoute() {
  const { section } = useParams({ strict: false });
  return <Settings section={isSectionId(section) ? section : undefined} />;
}
const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  // Old links name the section in the hash.
  beforeLoad: ({ location }) => {
    if (!/^\/settings\/?$/.test(location.pathname)) return;
    const section = legacySections[location.hash];
    if (!section) return;
    markSectionEntry("legacy_hash");
    throw redirect({
      to: "/settings/$section",
      params: { section },
      replace: true,
    });
  },
  component: withPreload(SettingsRoute, Settings),
});
const settingsSection = createRoute({
  getParentRoute: () => settings,
  path: "$section",
  beforeLoad: ({ params }) => {
    if (!isSectionId(params.section))
      throw redirect({ to: "/settings", replace: true });
  },
});
const sessions = createRoute({
  getParentRoute: () => root,
  path: "/settings/sessions",
  component: Sessions,
});
const characterSettings = createRoute({
  getParentRoute: () => root,
  path: "/settings/characters",
  component: CharacterLibrary,
});
const courseCast = createRoute({
  getParentRoute: () => root,
  path: "/courses/$courseId/cast",
  component: withPreload(CourseCastRoute, CourseCast),
});
function CourseCastRoute() {
  const { courseId } = useParams({ from: "/courses/$courseId/cast" });
  return <CourseCast courseId={courseId} />;
}
const streak = createRoute({
  getParentRoute: () => root,
  path: "/streak",
  component: ProgressPage,
});
const analytics = createRoute({
  getParentRoute: () => root,
  path: "/analytics",
  component: LearningAnalyticsPage,
});
const lessonTest = createRoute({
  getParentRoute: () => root,
  path: "/lesson/$lessonId/test",
  component: LessonTestRoute,
});
const review = createRoute({
  getParentRoute: () => root,
  path: "/review",
  component: ReviewSession,
});
const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  component: withPreload(SignInRoute, SignIn),
});
const ssoBridge = createRoute({
  getParentRoute: () => root,
  path: "/sso-bridge",
  component: SsoBridge,
});
const publicPreview = createRoute({
  getParentRoute: () => root,
  path: "/c/$token",
  component: withPreload(PublicPreviewRoute, PublicPreviewPage),
});
function PublicPreviewRoute() {
  const { token } = useParams({ from: "/c/$token" });
  return <PublicPreviewPage token={token} />;
}
function SignInRoute() {
  const navigate = useNavigate();
  return <SignIn onSignedIn={(path: string) => void navigate({ to: path })} />;
}
export const createAppRouter = (history?: RouterHistory) => {
  const router = buildRouter(history);
  // Same-app links and redirects navigate through the router (see lib/navigation).
  registerNavigator((to) => router.history.push(to));
  registerPreloader((to) => {
    // A failed warm-up is retried by the navigation itself.
    router.preloadRoute({ to } as never).catch(() => {});
  });
  return router;
};
const buildRouter = (history?: RouterHistory) =>
  createRouter({
    history,
    defaultPendingComponent: RoutePending,
    defaultErrorComponent: RouteError,
    defaultNotFoundComponent: RouteUnavailable,
    notFoundMode: "root",
    routeTree: root.addChildren([
      index,
      courses,
      createCourse,
      marketplace,
      marketplaceCourse,
      moderation,
      moderationNotices,
      moderationBlocked,
      course,
      lesson,
      profile,
      profileSetup,
      credits,
      billing,
      more,
      friends,
      friendInvite,
      leagues,
      notes,
      bookmarks,
      settings.addChildren([settingsSection]),
      characterSettings,
      courseCast,
      sessions,
      streak,
      analytics,
      lessonTest,
      review,
      signIn,
      ssoBridge,
      publicPreview,
    ]),
  });
const router = createAppRouter();
declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
export default function App() {
  return <RouterProvider router={router} />;
}
