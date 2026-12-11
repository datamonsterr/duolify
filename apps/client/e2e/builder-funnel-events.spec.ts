import { gunzipSync } from "node:zlib";
import { test, expect } from "./accounts-fixture";
import { apiBase } from "./servers";

// CB18: the client-owned builder events reach PostHog with ids, counts and enums only. The web build
// must carry a (fixture) PostHog key, for example
//   VITE_POSTHOG_KEY=phc_e2e VITE_POSTHOG_HOST=http://127.0.0.1:4090 mise run client:e2e
// otherwise the SDK is disabled by design and nothing is captured, so the spec skips with that reason.
// API-owned outcomes are asserted by the Go integration test TestBuilderEventsHonorConsentAndContainNoText.
// The SDK drops events from user agents that look like bots, and headless Chromium does.
test.use({
  userAgent:
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
});
test.skip(
  !process.env.VITE_POSTHOG_KEY,
  "the web build has no PostHog key (set VITE_POSTHOG_KEY when building and running)",
);

type Captured = { event: string; properties: Record<string, unknown> };

function decode(buffer: Buffer | null): Captured[] {
  if (!buffer?.length) return [];
  const attempts: (() => string)[] = [
    () => buffer.toString("utf8"),
    () => gunzipSync(buffer).toString("utf8"),
    () =>
      Buffer.from(
        decodeURIComponent(buffer.toString("utf8").replace(/^data=/, "")),
        "base64",
      ).toString("utf8"),
  ];
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt()) as unknown;
      const list = Array.isArray(parsed)
        ? parsed
        : ((parsed as { batch?: unknown[] }).batch ?? [parsed]);
      return list.filter(
        (e): e is Captured =>
          typeof (e as Captured)?.event === "string" &&
          typeof (e as Captured).properties === "object",
      );
    } catch {
      /* try the next encoding */
    }
  }
  return [];
}

test("builder_funnel_events", async ({ page, request }) => {
  test.setTimeout(150_000);
  const captured: Captured[] = [];
  // A stand-in PostHog host: capture endpoints record, everything else (config, flags) answers empty.
  await page.route("http://127.0.0.1:4090/**", async (route) => {
    const url = new URL(route.request().url());
    if (/^\/(e|batch|i\/v0\/e)\/?$/.test(url.pathname))
      captured.push(...decode(route.request().postDataBuffer()));
    await route.fulfill({
      json: url.pathname.startsWith("/flags")
        ? { featureFlags: {}, flags: {} }
        : { status: 1 },
    });
  });
  await page.addInitScript(() => {
    localStorage.setItem("duolify.guided.course_builder", "on");
    // The SDK also treats an automated browser as a bot.
    Object.defineProperty(navigator, "webdriver", { get: () => false });
    Object.defineProperty(navigator, "userAgentData", { get: () => undefined });
  });
  await page.route("**/v1/builder-sessions**", async (route) => {
    const original = route.request();
    const target = new URL(original.url());
    target.host = new URL(apiBase).host;
    const headers = original.headers();
    delete headers.origin;
    await route.fulfill({
      response: await request.fetch(target.href, {
        method: original.method(),
        headers,
        data: original.postData() ?? undefined,
      }),
    });
  });
  await page.goto("/courses");
  const topic = "Zanzibar cartography";
  await page.goto("/courses/create");
  await page.getByLabel("Message").fill(topic);
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByRole("button", { name: "Just for fun" }).click();
  await page.getByRole("button", { name: "The basics" }).click();
  await page.getByRole("button", { name: "History" }).click();
  await page.getByRole("button", { name: "Continue · 2 picked" }).click();
  await page.getByRole("button", { name: "Make a plan" }).click();
  await page.getByRole("button", { name: "Create course" }).click();
  await expect(
    page.getByRole("heading", { name: /^Lesson 1 .*v1$/ }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Shorter", exact: true }).click();
  await page.getByLabel("Message").fill("Make the pelican jokes funnier");
  await page.getByRole("button", { name: "Update lesson" }).click();
  await expect(
    page.getByRole("heading", { name: /^Lesson 1 .*v2$/ }),
  ).toBeVisible({ timeout: 60_000 });

  // A reload resumes the saved session.
  await page.reload();
  await expect(
    page.getByRole("heading", { name: /^Lesson 1 .*v2$/ }),
  ).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() => captured.filter((e) => e.event.startsWith("builder_")).length, {
      timeout: 30_000,
    })
    .toBeGreaterThanOrEqual(3);

  const builder = captured.filter((e) => e.event.startsWith("builder_"));
  const names = new Set(builder.map((e) => e.event));
  expect(names).toContain("builder_preview_opened");
  expect(names).toContain("builder_session_resumed");
  // Client observations never duplicate API transition outcomes.
  for (const name of names)
    expect(["builder_preview_opened", "builder_session_resumed"]).toContain(
      name,
    );
  const common = new Set([
    "distinct_id",
    "platform",
    "app_version",
    "source",
    "token",
    "$lib",
    "$lib_version",
  ]);
  const allowed: Record<string, string[]> = {
    builder_session_resumed: ["session_id", "session_revision", "stage_id"],
    builder_preview_opened: ["version_id", "version_number"],
  };
  for (const e of builder) {
    for (const key of Object.keys(e.properties)) {
      if (key.startsWith("$") || common.has(key)) continue;
      expect(allowed[e.event], `${e.event}.${key}`).toContain(key);
    }
    const text = JSON.stringify(e.properties);
    for (const secret of ["Zanzibar", "cartography", "pelican", "Shorter"])
      expect(text).not.toContain(secret);
    expect(e.properties.source).toBe("client");
  }
});
