/* global console, document, localStorage, MutationObserver, Request, Response, URL, URLSearchParams, window */
(() => {
  if (window.top !== window) return;

  // Browser session and data for isolated, backend-free screenshots. Never loaded by the app.
  const { origin, pathname, search } = window.location;
  const screen = new URLSearchParams(search).get("screen");
  const browsePricing = pathname === "/credits" && screen === "pricing";
  const signedIn =
    screen === "learner" ||
    [
      "/courses",
      "/course/astronomy",
      "/lesson/sky",
      "/credits",
      "/profile",
      "/settings",
    ].includes(pathname);
  const learner = {
    id: "10000000-0000-4000-8000-000000000001",
    display_name: "Learner",
    locale: "en",
    time_zone: "UTC",
    background: "New to astronomy",
    analytics_opt_out: true,
    welcome_state: "completed",
    tour_state: "completed",
  };
  const preferences = {
    learner_id: learner.id,
    locale: learner.locale,
    time_zone: learner.time_zone,
    daily_minutes: null,
    daily_xp: null,
    reminder_enabled: false,
    reminder_time: "18:00",
  };
  const lessonEstimate = {
    lesson_length: "medium",
    narration: true,
    credits: 190,
    content_credits: 140,
    narration_credits: 50,
    pricing_version: "usd-launch-2026-11-08",
  };
  const responses = new Map([
    ["/v1/me", learner],
    [
      "/v1/me/onboarding",
      { welcome_state: learner.welcome_state, tour_state: learner.tour_state },
    ],
    [
      "/v1/me/profile",
      {
        ...preferences,
        goal: "Recognize the night sky",
        topic: "Astronomy",
        background: learner.background,
        level: "beginner",
        setup_completed: true,
        text_limit: 2000,
      },
    ],
    [
      "/v1/me/settings",
      {
        ...preferences,
        appearance: "system",
        motion: "system",
        narration: true,
        narration_speed: 1,
        captions: true,
        text_size: 1,
        ui_sounds: false,
        haptics: browsePricing ? "off" : "system",
        fullscreen_on_rotate: true,
        autoplay: true,
        auto_send_after_dictation: false,
        single_key_shortcuts: false,
        analytics_opt_out: learner.analytics_opt_out,
      },
    ],
    [
      "/v1/me/credits",
      {
        available: 120,
        daily_free: {
          available: 0,
          granted: 46,
          resets_at: "2026-12-10T00:00:00Z",
          timezone: "UTC",
        },
        purchased: 120,
        subscription: 0,
        reserved: 0,
        recent_activity: [],
      },
    ],
    ["/v1/gamification", { daily_xp: 23, daily_goal: 46 }],
    ["/v1/gamification/streak", { current_days: 3, today_done: true }],
    ["/v1/gamification/league", { state: "not_joined" }],
    ["/v1/courses/examples", { examples: [] }],
    ["/v1/courses/astronomy/lesson-estimate", lessonEstimate],
    ["/v1/courses/plants/lesson-estimate", lessonEstimate],
    ["/v1/moderation/notices", []],
    [
      "/v1/social/identity",
      { username: "learner", display_name: learner.display_name },
    ],
    [
      "/v1/social/settings",
      {
        discoverable: true,
        request_policy: "everyone",
        show_streak_to_friends: true,
        course_invites_from: "friends",
        findable_by_username: true,
      },
    ],
    ["/v1/characters", []],
  ]);

  const fetchOriginal = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input, origin);
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    if (
      url.origin === origin &&
      method === "POST" &&
      url.pathname === "/v1/auth/refresh"
    ) {
      return signedIn
        ? Response.json({ access_token: "screens-fixture", expires_in: 900 })
        : Response.json({ error: "Signed out" }, { status: 401 });
    }
    if (signedIn && url.origin === origin && method === "GET") {
      if (url.pathname === "/v1/pricing")
        return fetchOriginal("/quality-pricing.json");
      if (responses.has(url.pathname))
        return Response.json(responses.get(url.pathname));
    }
    const response = await fetchOriginal(input, init);
    if (
      url.origin === origin &&
      url.pathname.startsWith("/v1/") &&
      response.headers.get("content-type")?.includes("text/html")
    ) {
      console.error(`Screens fixture: ${method} ${url.pathname} returned HTML`);
    }
    return response;
  };

  // Pricing is a tab in the wallet. Open it through the real UI for its own sweep cell.
  if (browsePricing) {
    // A scripted click has no browser user activation for the vibration API.
    localStorage.setItem("duolify.haptics", "off");
    const openPricing = new MutationObserver(() => {
      const button = document.querySelector(".wallet-btn-options");
      if (!button) return;
      openPricing.disconnect();
      button.click();
    });
    openPricing.observe(document, { childList: true, subtree: true });
  }
})();
