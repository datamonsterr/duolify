import { OnboardingGate } from "../onboarding/OnboardingGate";
import { useUiPreferences } from "../design/localization/Preferences";
import { Link, Outlet, useRouterState } from "@tanstack/react-router";
import {
  type ReactNode,
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { trackNavigation, trackScreen } from "../../lib/analytics";
import { HeaderStats, SupportRail } from "./SupportRail";
import { Icon } from "../design/Icon";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { useShellSession } from "./ShellSession";
import { currentDestination, navigation, screenForPath } from "./navigation";
import { useMobileLayout, useRailLayout } from "./useAdaptiveLayout";
import { ShellSession } from "./ShellSession";
import { Brand } from "../design/brand/Brand";
import { useHelpShortcut } from "../hotkeys/escape";

const ShellHotkeys = lazy(() => import("../hotkeys/ShellHotkeys"));
const SidebarTools = lazy(() =>
  import("./SidebarTools").then(({ SidebarTools }) => ({
    default: SidebarTools,
  })),
);

function DestinationLink({
  item,
  mobile = false,
}: {
  item: (typeof navigation)[number];
  mobile?: boolean;
}) {
  const { t } = useUiPreferences();
  const path = useRouterState({ select: (state) => state.location.pathname });
  return (
    <Link
      data-tour={item.id}
      to={item.to}
      activeOptions={{ exact: true }}
      aria-current={currentDestination(path) === item.id ? "page" : undefined}
      onClick={() =>
        trackNavigation(item.id, mobile ? "bottom_tabs" : "sidebar")
      }
    >
      <Icon name={item.icon} />
      <span>
        {t(
          item.id === "notes" && mobile ? "nav.notes_short" : `nav.${item.id}`,
        )}
      </span>
    </Link>
  );
}
/**
 * Keyboard-versus-pointer modality for the programmatic H1 focus: the ring shows only after a key
 * press (see shell.css), so a mouse or touch navigation leaves no 3px box on the heading.
 */
function useInputModality() {
  useEffect(() => {
    const root = document.documentElement;
    const keyboard = (event: KeyboardEvent) => {
      if (!["Shift", "Control", "Alt", "Meta"].includes(event.key))
        root.dataset.input = "keyboard";
    };
    const pointer = () => {
      root.dataset.input = "pointer";
    };
    document.addEventListener("keydown", keyboard, true);
    document.addEventListener("pointerdown", pointer, true);
    return () => {
      document.removeEventListener("keydown", keyboard, true);
      document.removeEventListener("pointerdown", pointer, true);
      delete root.dataset.input;
    };
  }, []);
}

/** Header, left: the active course and a way to change it; the brand until there is a course. */
function CourseSwitcher({ mobile }: { mobile: boolean }) {
  const { t } = useUiPreferences();
  const shell = useShellSession();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const { data } = useQuery({
    queryKey: ["courses"],
    queryFn: () => api.courses(),
    retry: false,
  });
  // The route is the source of truth; ShellSession remembers the course only after this render.
  const routed = /^\/course\/([^/]+)\/?$/.exec(path)?.[1];
  const remembered = routed ? decodeURIComponent(routed) : shell.courseId();
  const active =
    data?.find((course) => course.id === remembered) ??
    data?.find((course) => course.id === data.active_course_id) ??
    data?.[0];
  // The sidebar already carries the brand wherever it is visible (from 48rem).
  if (!active) return mobile ? <Brand to="/" /> : null;
  return (
    <Link
      className="course-switcher"
      to="/courses"
      aria-label={`${active.title}, ${t("shell.switch_course")}`}
      onClick={() => trackNavigation("courses", "header")}
    >
      <span className="course-tile" aria-hidden="true">
        <Icon name="courses" />
      </span>
      <span>{active.title}</span>
      <Icon name="chevron" className="switcher-chevron" />
    </Link>
  );
}

export function AppShell({ notice }: { notice?: ReactNode }) {
  const { t } = useUiPreferences();
  const path = useRouterState({ select: (state) => state.location.pathname });
  const status = useRouterState({ select: (state) => state.status });
  const mobile = useMobileLayout();
  // Lessons, lesson tests and the daily Review (KR-3) are full-page, shell-free routes.
  const focused = /^\/(?:lesson\/[^/]+(?:\/test)?|review)\/?$/.test(path);
  const rail = useRailLayout();
  useInputModality();
  const main = useRef<HTMLElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  useHelpShortcut(helpOpen, () => setHelpOpen(true), screenForPath(path));
  const positions = useRef(new Map<string, number>());
  const lastScreen = useRef<string | null>(null);
  useLayoutEffect(() => {
    const node = main.current!;
    const position = positions.current.get(path) ?? 0;
    node.scrollTop = position;
    const remember = () => positions.current.set(path, node.scrollTop);
    node.addEventListener("scroll", remember);
    return () => node.removeEventListener("scroll", remember);
  }, [path]);
  useEffect(() => {
    const node = main.current!;
    let complete = false;
    const focus = () => {
      const heading = node.querySelector<HTMLElement>("h1");
      if (!heading || complete) return;
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
      node.scrollTop = positions.current.get(path) ?? 0;
      complete = true;
      if (status === "idle" && lastScreen.current !== path) {
        trackScreen(screenForPath(path));
        lastScreen.current = path;
      }
    };
    focus();
    const observer = new MutationObserver(focus);
    observer.observe(node, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [path, status]);
  return (
    <ShellSession>
      <div
        className={`app-frame${focused ? " focused-frame" : ""}${rail && !focused ? " has-rail" : ""}`}
      >
        <a href="#main-content" className="skip-link">
          {t("shell.skip")}
        </a>
        {!focused && (
          <>
            <aside className="sidebar">
              <Brand to="/" />
              {!mobile && (
                <nav className="sidebar-nav" aria-label={t("shell.main")}>
                  {navigation.map((item) => (
                    <DestinationLink key={item.id} item={item} />
                  ))}
                </nav>
              )}
              {!mobile && (
                <Suspense fallback={null}>
                  <SidebarTools
                    surface={screenForPath(path)}
                    onShowHelp={() => setHelpOpen(true)}
                  />
                </Suspense>
              )}
            </aside>
            {rail ? (
              <SupportRail revision={path} />
            ) : (
              <header className="shell-header">
                <CourseSwitcher mobile={mobile} />
                <HeaderStats revision={path} goal={!mobile} />
              </header>
            )}
          </>
        )}
        <main className="app-main" id="main-content" tabIndex={-1} ref={main}>
          {notice}
          <Outlet />
          <OnboardingGate path={path} />
        </main>
        <Suspense fallback={null}>
          <ShellHotkeys path={path} open={helpOpen} setOpen={setHelpOpen} />
        </Suspense>
        {!focused && (
          <>
            {mobile && (
              <nav className="bottom-tabs" aria-label={t("shell.main")}>
                {navigation.map((item) => (
                  <DestinationLink key={item.id} item={item} mobile />
                ))}
              </nav>
            )}
          </>
        )}
      </div>
    </ShellSession>
  );
}
