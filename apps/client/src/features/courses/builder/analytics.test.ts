import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  configureAnalytics,
  setAnalyticsConsent,
} from "../../../lib/analytics";
import { posthog } from "../../../lib/posthog";
import {
  builderClientEvents,
  builderEventProperties,
  builderStageIds,
  resetBuilderAnalytics,
  trackBuilderPreviewOpened,
  trackBuilderResumed,
} from "./analytics";

vi.mock("../../../lib/posthog", () => ({
  posthog: {
    capture: vi.fn(),
    identify: vi.fn(),
    has_opted_out_capturing: vi.fn(() => false),
    opt_out_capturing: vi.fn(),
    opt_in_capturing: vi.fn(),
  },
}));

const learnerId = "11111111-1111-4111-8111-111111111111";
const sessionId = "22222222-2222-4222-8222-222222222222";
const versionId = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  vi.clearAllMocks();
  resetBuilderAnalytics();
  configureAnalytics({ learnerId, optedOut: false, platform: "web" });
});

// builder_event_allowlist: the client registry equals the client rows of the spec catalogue.
describe("builder_event_allowlist", () => {
  it("lists exactly the client-owned events and properties of the spec", () => {
    const spec = readFileSync(
      resolve(
        __dirname,
        "../../../../../../openspec/changes/course-builder-chat/specs/analytics/spec.md",
      ),
      "utf8",
    );
    const rows = [
      ...spec.matchAll(/^\| `(builder_[a-z_]+)` \| client \| ([^|]*)\|$/gim),
    ];
    const want = Object.fromEntries(
      rows.map((m) => [
        m[1],
        m[2]
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean)
          .sort(),
      ]),
    );
    const have = Object.fromEntries(
      Object.entries(builderClientEvents).map(([name, props]) => [
        name,
        Object.keys(props).sort(),
      ]),
    );
    expect(have).toEqual(want);
    expect(Object.keys(want)).toHaveLength(2);
  });

  it("registers the same stage IDs as the spec", () => {
    expect([...builderStageIds]).toEqual([
      "guided",
      "details",
      "plan_create",
      "preview_refine",
    ]);
  });
});

describe("builder client events", () => {
  it("send ids, counts and enums only, tagged as client events", () => {
    trackBuilderResumed({
      session_id: sessionId,
      revision: 4,
      state: "plan_ready",
    });
    trackBuilderPreviewOpened({ version_id: versionId, version_number: 2 });
    expect(vi.mocked(posthog.capture).mock.calls).toEqual([
      [
        "builder_session_resumed",
        expect.objectContaining({
          session_id: sessionId,
          session_revision: 4,
          stage_id: "plan_create",
          source: "client",
          distinct_id: learnerId,
        }),
      ],
      [
        "builder_preview_opened",
        expect.objectContaining({ version_id: versionId, version_number: 2 }),
      ],
    ]);
  });

  it("send each once and skip a brand-new session", () => {
    const session = { session_id: sessionId, revision: 3, state: "details" };
    trackBuilderResumed(session);
    trackBuilderResumed(session);
    trackBuilderResumed({ ...session, session_id: versionId, revision: 1 });
    trackBuilderPreviewOpened({ version_id: versionId, version_number: 1 });
    trackBuilderPreviewOpened({ version_id: versionId, version_number: 1 });
    expect(posthog.capture).toHaveBeenCalledTimes(2);
  });

  it("drop the whole event when a value is not an id, count or enum", () => {
    expect(
      builderEventProperties("builder_preview_opened", {
        version_id: "my private topic",
        version_number: 1,
      }),
    ).toBeNull();
    expect(
      builderEventProperties("builder_preview_opened", {
        version_id: versionId,
        version_number: -1,
      }),
    ).toBeNull();
    expect(
      builderEventProperties("builder_session_resumed", {
        session_id: sessionId,
        session_revision: 2,
        stage_id: "Astronomy for beginners",
      }),
    ).toBeNull();
    const kept = builderEventProperties("builder_preview_opened", {
      version_id: versionId,
      version_number: 3,
      topic: "Astronomy",
      html: "<b>x</b>",
    });
    expect(kept).toEqual({ version_id: versionId, version_number: 3 });
  });

  it("stay silent when the Learner opted out or posthog throws", () => {
    setAnalyticsConsent(false);
    trackBuilderPreviewOpened({ version_id: versionId, version_number: 1 });
    expect(posthog.capture).not.toHaveBeenCalled();
    setAnalyticsConsent(true);
    vi.mocked(posthog.capture).mockImplementationOnce(() => {
      throw new Error("offline");
    });
    expect(() =>
      trackBuilderResumed({
        session_id: sessionId,
        revision: 2,
        state: "guided",
      }),
    ).not.toThrow();
  });
});
