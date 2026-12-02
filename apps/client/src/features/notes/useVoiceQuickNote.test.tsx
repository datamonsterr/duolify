import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { createRef, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import approvedPricing from "../pricing/fixtures/approved.json";
import { pricingQueryKey } from "../pricing/query";

const saveNote = vi.fn();
const undoSavedNote = vi.fn();
const showToast = vi.fn();
const track = vi.fn();
const requestFormat = vi.fn();
const setFormatTurnsLeft = vi.fn();
vi.mock("./format-turns", () => ({
  requestFormat: (...a: unknown[]) => requestFormat(...a),
  setFormatTurnsLeft: (...a: unknown[]) => setFormatTurnsLeft(...a),
}));
vi.mock("./save-note", () => ({
  saveNote: (...a: unknown[]) => saveNote(...a),
  undoSavedNote: (...a: unknown[]) => undoSavedNote(...a),
}));
vi.mock("../../components/toast", () => ({
  showToast: (...a: unknown[]) => showToast(...a),
}));
vi.mock("../../lib/analytics", () => ({
  trackVoiceQuickNote: (...a: unknown[]) => track(...a),
}));

import {
  startVoiceQuickNote,
  stopVoiceQuickNote,
  useVoiceQuickNote,
  type QuickNotePlayer,
} from "./useVoiceQuickNote";

function setup(over: Partial<QuickNotePlayer> = {}, quickNoteCredits?: number) {
  const player: QuickNotePlayer = {
    courseId: "c1",
    lessonId: "l1",
    slideIndex: 2,
    slideTitle: "Why the sky is blue",
    timeMs: 4321.6,
    playing: true,
    pause: vi.fn(() => void (player.playing = false)),
    play: vi.fn(() => void (player.playing = true)),
    ...over,
  };
  const controls = createRef<{ press: () => void; release: () => void }>();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  if (quickNoteCredits !== undefined) {
    const pricing = structuredClone(approvedPricing);
    pricing.actions.quick_note.credits = quickNoteCredits;
    queryClient.setQueryData(pricingQueryKey, pricing);
  }
  const wrapper =
    quickNoteCredits !== undefined
      ? ({ children }: { children: ReactNode }) => (
          <QueryClientProvider client={queryClient}>
            {children}
          </QueryClientProvider>
        )
      : undefined;
  const hook = renderHook(
    () =>
      useVoiceQuickNote({
        surface: "immersive",
        controls,
        getPlayer: () => player,
      }),
    { wrapper },
  );
  return { player, controls, hook };
}

beforeEach(() => {
  vi.clearAllMocks();
  saveNote.mockResolvedValue({ actionKey: "k1", id: "n1", synced: true });
});

describe("useVoiceQuickNote", () => {
  it("pauses a playing Lesson on press and resumes it on release", () => {
    const { player, hook } = setup();
    act(() => hook.result.current.onRecording(true));
    expect(player.pause).toHaveBeenCalledOnce();
    act(() => hook.result.current.onRecording(false));
    expect(player.play).toHaveBeenCalledOnce();
  });

  it("does not resume when the Learner pressed Play meanwhile", () => {
    const { player, hook } = setup();
    act(() => hook.result.current.onRecording(true));
    player.playing = true;
    act(() => hook.result.current.onRecording(false));
    expect(player.play).not.toHaveBeenCalled();
  });

  it("does not touch a Lesson that was already paused", () => {
    const { player, hook } = setup({ playing: false });
    act(() => hook.result.current.onRecording(true));
    act(() => hook.result.current.onRecording(false));
    expect(player.pause).not.toHaveBeenCalled();
    expect(player.play).not.toHaveBeenCalled();
  });

  it("saves the transcript anchored to the press moment as a voice note, then offers Undo", async () => {
    const { player, hook } = setup({
      region: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
    });
    act(() => hook.result.current.onRecording(true));
    player.timeMs = 9999;
    player.slideIndex = 7;
    await act(() =>
      hook.result.current.onTranscript({
        text: " Orange sky ",
        language: "en",
      }),
    );
    const call = saveNote.mock.calls[0][0];
    expect(call.body).toBe("Orange sky");
    expect(call.voice).toBe(true);
    expect(call.context).toMatchObject({
      source: "slide",
      courseId: "c1",
      lessonId: "l1",
      slideId: 2,
      slideTitle: "Why the sky is blue",
      anchor: {
        playbackMs: 4322,
        rect: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
        input: "voice",
      },
    });
    const toast = showToast.mock.calls[0][0];
    expect(toast.action.label).toBeTruthy();
    toast.action.onAction();
    expect(undoSavedNote).toHaveBeenCalledWith({
      actionKey: "k1",
      id: "n1",
      synced: true,
    });
    expect(track.mock.calls.map((c) => c[0].event)).toEqual([
      "voice_quick_note_started",
      "voice_quick_note_saved",
      "voice_quick_note_undone",
    ]);
  });

  it("a cancelled recording saves nothing", async () => {
    const { hook } = setup();
    act(() => hook.result.current.onRecording(true));
    act(() => hook.result.current.onCancelled());
    await act(() =>
      hook.result.current.onTranscript({ text: "late", language: "en" }),
    );
    expect(saveNote).not.toHaveBeenCalled();
    expect(track.mock.calls[track.mock.calls.length - 1]?.[0].event).toBe(
      "voice_quick_note_cancelled",
    );
  });

  it("analytics payloads carry no text, title or ids", async () => {
    const { hook } = setup();
    act(() => hook.result.current.onRecording(true));
    await act(() =>
      hook.result.current.onTranscript({
        text: "secret words",
        language: "en",
      }),
    );
    act(() => hook.result.current.onNotice({ kind: "empty", retry: true }));
    const blob = JSON.stringify(track.mock.calls);
    expect(blob).not.toContain("secret");
    expect(blob).not.toContain("sky");
    expect(blob).not.toContain("l1");
    expect(track.mock.calls[track.mock.calls.length - 1]?.[0]).toMatchObject({
      event: "voice_quick_note_failed",
      reason: "empty",
    });
  });

  it("exports start and stop actions that drive the mounted control", () => {
    const press = vi.fn();
    const release = vi.fn();
    const { controls } = setup();
    expect(startVoiceQuickNote()).toBe(false);
    (controls as { current: unknown }).current = { press, release };
    // Mounted hook registered its controls on render.
    const again = renderHook(() =>
      useVoiceQuickNote({
        surface: "player",
        controls,
        getPlayer: () => setup().player,
      }),
    );
    expect(startVoiceQuickNote()).toBe(true);
    expect(stopVoiceQuickNote()).toBe(true);
    expect(press).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    again.unmount();
    expect(startVoiceQuickNote()).toBe(false);
  });

  it("keeps Undo and tells the badge how many free formats are left", async () => {
    saveNote.mockResolvedValue({
      actionKey: "k1",
      id: "n1",
      synced: true,
      freeFormatsLeft: 3,
    });
    const { hook } = setup();
    act(() => hook.result.current.onRecording(true));
    await act(() =>
      hook.result.current.onTranscript({ text: "hello", language: "en" }),
    );
    expect(setFormatTurnsLeft).toHaveBeenCalledWith(3);
    expect(showToast.mock.calls[0][0].action.label).toBe("Undo");
  });

  it("past the free formats the saved toast shows the credit price and offers one action, Format, asking the API only when pressed", async () => {
    saveNote.mockResolvedValue({
      actionKey: "k1",
      id: "n1",
      synced: true,
      freeFormatsLeft: 0,
      formatOffer: true,
    });
    requestFormat.mockResolvedValue({ status: "enrichment_pending" });
    const { hook } = setup({}, 2);
    act(() => hook.result.current.onRecording(true));
    await act(() =>
      hook.result.current.onTranscript({ text: "hello", language: "en" }),
    );
    const toast = showToast.mock.calls[0][0];
    expect(toast.message).toBe("Saved. Format it for 2 credits?");
    expect(toast.action.label).toBe("Format");
    expect(requestFormat).not.toHaveBeenCalled();
    act(() => toast.action.onAction());
    expect(requestFormat).toHaveBeenCalledWith("n1");
  });

  it("uses singular credit wording for 1 credit and avoids literal placeholders when pricing is unavailable", async () => {
    saveNote.mockResolvedValue({
      actionKey: "k1",
      id: "n1",
      synced: true,
      freeFormatsLeft: 0,
      formatOffer: true,
    });
    const singular = setup({}, 1);
    act(() => singular.hook.result.current.onRecording(true));
    await act(() =>
      singular.hook.result.current.onTranscript({
        text: "hello",
        language: "en",
      }),
    );
    expect(showToast.mock.calls[0][0].message).toBe(
      "Saved. Format it for 1 credit?",
    );

    const noPrice = setup();
    act(() => noPrice.hook.result.current.onRecording(true));
    await act(() =>
      noPrice.hook.result.current.onTranscript({
        text: "hello",
        language: "en",
      }),
    );
    const fallbackMessage = showToast.mock.calls[1][0].message;
    expect(fallbackMessage).toBe("Saved. Format it?");
    expect(fallbackMessage).not.toContain("{count}");
    expect(fallbackMessage).not.toContain("(credits)");
  });
});
