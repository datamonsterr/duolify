import { ActionFooter } from "../design/sheet/ActionFooter";
import { Button } from "../design/Button";
import { ActionBar } from "../design/layout";
import { closeWithSheetMotion } from "../design/sheet/sheetMotion";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { ResponsivePanel } from "../shell/AdaptiveLayouts";
import { trackGuidedUi, trackVoice } from "../../lib/analytics";
import { anchorToWire, noteQueue, type QueuedNote } from "./note-queue";
import { session } from "../accounts/session";
import {
  saveNote,
  undoSavedNote,
  type NoteContext,
  type NoteSyncFn,
} from "./save-note";
import { AppLink } from "../../lib/navigation";
import { VoiceButton } from "../voice/VoiceButton";
import { useUiPreferences } from "../design/localization/Preferences";
import "./quick-note.css";

export type QuickNoteContext = NoteContext;

export type QuickNotePanelProps = {
  open: boolean;
  onClose: () => void;
  context: QuickNoteContext;
  onSync?: NoteSyncFn;
  isOffline?: boolean;
  /** "bubble": a round mic icon; the dictated-note confirmation is a toast with Undo. */
  voiceVariant?: "default" | "bubble";
  /** Media query under which the panel is a modal sheet (see ResponsivePanel). */
  sheetQuery?: string;
};

const ENRICH_LABEL =
  "AI enriches typed notes automatically · 2 credits (daily free)"; // @noncommercial-number

const quickNoteDrafts = new Map<string, string>();

function getDraftKey(ctx: QuickNoteContext): string {
  return `${ctx.source}:${ctx.courseId ?? ""}:${ctx.lessonId ?? ""}:${ctx.slideId ?? ""}`;
}

export function clearQuickNoteDrafts(): void {
  quickNoteDrafts.clear();
}

export function QuickNotePanel({
  open,
  onClose,
  context,
  onSync,
  isOffline = false,
  voiceVariant = "default",
  sheetQuery,
}: QuickNotePanelProps) {
  const { t } = useUiPreferences();
  const draftKey = getDraftKey(context);
  const [activeNote, setActiveNote] = useState<QueuedNote | null>(() => {
    // An anchored note is a new moment each time: only a still-unsynced one is reopened.
    const queued = noteQueue
      .getQueue()
      .filter(
        (item) =>
          !context.anchor ||
          (item.anchor &&
            item.status !== "synced" &&
            item.anchor.playbackMs === context.anchor.playbackMs &&
            JSON.stringify(item.anchor.rect ?? null) ===
              JSON.stringify(context.anchor.rect ?? null)),
      );
    return (
      queued.find((item) => {
        if (item.source !== context.source) return false;
        if (context.lessonId && item.lessonId !== context.lessonId)
          return false;
        if (context.slideId !== undefined && item.slideId !== context.slideId)
          return false;
        return true;
      }) ?? null
    );
  });
  const [noteText, setNoteTextState] = useState(
    () => activeNote?.rawText ?? quickNoteDrafts.get(draftKey) ?? "",
  );
  const setNoteText = (val: string) => {
    setNoteTextState(val);
    if (!activeNote) {
      if (val) {
        quickNoteDrafts.set(draftKey, val);
      } else {
        quickNoteDrafts.delete(draftKey);
      }
    }
  };
  const [status, setStatus] = useState<"draft" | "offline_saved" | "synced">(
    () =>
      activeNote
        ? activeNote.status === "synced"
          ? "synced"
          : "offline_saved"
        : "draft",
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const reportedOpen = useRef(false);

  useEffect(() => {
    if (open) {
      if (!reportedOpen.current) {
        reportedOpen.current = true;
        trackGuidedUi({ event: "ui_sheet_opened", sheetId: "quick_note" });
      }
      if (status === "draft" && !activeNote) {
        setTimeout(() => textareaRef.current?.focus(), 50);
      }
    } else {
      reportedOpen.current = false;
    }
  }, [open, status, activeNote]);

  // A dictated note is saved at once; Undo removes it again (device queue and, when synced, the server).
  const [dictated, setDictated] = useState<{
    actionKey: string;
    id?: string;
  } | null>(null);

  const saving = useRef(false);
  const handleSave = async (dictation?: string) => {
    const body = dictation ?? noteText;
    const trimmed = body.trim();
    if (!trimmed || saving.current) return;
    saving.current = true;
    try {
      await save(body, dictation);
    } finally {
      saving.current = false;
    }
  };
  const save = async (body: string, dictation?: string) => {
    quickNoteDrafts.delete(draftKey);
    const online =
      !isOffline && (typeof navigator === "undefined" || navigator.onLine);
    let syncing = false;
    try {
      const res = await saveNote({
        context,
        body,
        voice: dictation !== undefined,
        online,
        onSync,
        onQueued: (queued) => {
          setActiveNote(queued);
          if (dictation !== undefined)
            setDictated({ actionKey: queued.actionKey });
          if (online) {
            syncing = true;
            setIsSyncing(true);
          } else setStatus("offline_saved");
        },
      });
      if (res.synced) {
        if (dictation !== undefined)
          setDictated({ actionKey: res.actionKey, id: res.id });
        setStatus("synced");
      } else setStatus("offline_saved");
    } finally {
      if (syncing) setIsSyncing(false);
    }
  };

  const undoDictation = async () => {
    if (!dictated) return;
    const saved = dictated;
    setDictated(null);
    setActiveNote(null);
    setNoteTextState("");
    setStatus("draft");
    trackVoice({
      event: "voice_transcript_discarded",
      purpose: "note",
      entry_point: "quick_note",
      edited: false,
    });
    await undoSavedNote(saved);
  };

  const undoRef = useRef(undoDictation);
  useEffect(() => {
    undoRef.current = undoDictation;
  });
  const bubble = voiceVariant === "bubble";
  const dictatedKey = dictated?.actionKey;
  useEffect(() => {
    if (!bubble || !dictatedKey) return;
    // Loaded on demand: toasts belong to the immersive presentation, not the first screen.
    void import("../../components/toast").then(({ showToast }) =>
      showToast({
        id: "note-saved",
        message: t("imm.saved"),
        action: {
          label: t("common.undo"),
          onAction: () => void undoRef.current(),
        },
      }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dictatedKey, bubble]);

  const handleManualSync = async () => {
    if (!activeNote) return;
    setIsSyncing(true);
    try {
      if (onSync) {
        const res = await onSync({
          actionKey: activeNote.actionKey,
          courseId: activeNote.courseId,
          lessonId: activeNote.lessonId,
          slideId: activeNote.slideId,
          slideTitle: activeNote.slideTitle,
          source: activeNote.source,
          anchor: activeNote.anchor,
          rawText: activeNote.rawText,
        });
        noteQueue.markSynced(activeNote.actionKey, res.id);
        setStatus("synced");
      } else {
        const res = await session.request<{ id: string; status: string }>(
          "/v1/notes",
          "POST",
          {
            action_key: activeNote.actionKey,
            course_id: activeNote.courseId,
            lesson_id: activeNote.lessonId,
            slide_id: activeNote.slideId,
            slide_title: activeNote.slideTitle,
            source: activeNote.source,
            anchor: anchorToWire(activeNote.anchor),
            raw_text: activeNote.rawText,
          },
        );
        noteQueue.markSynced(activeNote.actionKey, res.id);
        setStatus("synced");
      }
    } catch {
      setStatus("offline_saved");
    } finally {
      setIsSyncing(false);
    }
  };

  function returnToLesson(event: MouseEvent<HTMLButtonElement>) {
    closeWithSheetMotion(
      event.currentTarget.closest<HTMLElement>("[data-sheet-open]"),
      onClose,
    );
  }

  return (
    <ResponsivePanel
      title="Quick note"
      open={open}
      onClose={onClose}
      sheetQuery={sheetQuery}
    >
      <div className="quick-note-content">
        {context.slideTitle && (
          <span className="quick-note-chip">{context.slideTitle}</span>
        )}

        {context.lessonId && (status === "draft" || dictated) && (
          <VoiceButton
            purpose="note"
            entryPoint="quick_note"
            lessonId={context.lessonId}
            disabled={isSyncing}
            variant={voiceVariant}
            onTranscript={({ text }) => {
              trackVoice({
                event: "voice_transcript_used",
                purpose: "note",
                entry_point: "quick_note",
                edited: false,
              });
              // Typed text is never replaced by a dictation: the transcript joins it.
              if (noteText.trim())
                setNoteText(`${noteText.trimEnd()} ${text}`.slice(0, 2000));
              else void handleSave(text.slice(0, 2000));
            }}
          />
        )}
        {dictated && !bubble && (
          <p
            role="status"
            data-testid="voice-note-saved"
            className="quick-note-status"
          >
            Saved your dictated note.{" "}
            <button
              type="button"
              className="quick-note-link"
              data-testid="voice-note-undo"
              disabled={isSyncing}
              onClick={() => void undoDictation()}
            >
              Undo
            </button>
          </p>
        )}

        {status === "draft" && (
          <>
            <label className="quick-note-field">
              Your note
              <textarea
                ref={textareaRef}
                rows={5}
                maxLength={2000}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
                placeholder='e.g. Stars "move" because Earth spins west → east.'
              />
            </label>

            <span className="quick-note-help">
              {noteText.length} / 2,000 · Saved text stays yours. AI adds a
              separate summary.
            </span>

            <p className="quick-note-enrichment">{ENRICH_LABEL}</p>

            <ActionFooter>
              <button
                type="button"
                className="duo-button primary"
                onClick={() => void handleSave()}
                disabled={!noteText.trim() || isSyncing}
              >
                Save quick note
              </button>
            </ActionFooter>
          </>
        )}

        {status === "offline_saved" && (
          <div className="quick-note-result">
            <div
              className="quick-note-banner"
              data-tone="warning"
              role="status"
            >
              <b>Offline variant · saved on this device</b>
              <p>It will sync once you're online. Not backed up yet.</p>
            </div>
            <ActionBar
              className="quick-note-actions"
              primary={<Button onClick={returnToLesson}>Back to lesson</Button>}
              secondary={[
                <button
                  key="sync"
                  type="button"
                  className="duo-button secondary"
                  onClick={handleManualSync}
                  disabled={isSyncing}
                >
                  {isSyncing ? "Syncing…" : "Sync now"}
                </button>,
              ]}
            />
          </div>
        )}

        {status === "synced" && (
          <div className="quick-note-result">
            <div
              className="quick-note-banner"
              data-tone="success"
              role="status"
            >
              <b>Saved. Enrichment is pending.</b>
              <p>
                Synced to your account. The AI summary and tags appear in Quick
                notes.
              </p>
            </div>
            <div className="quick-note-banner" data-tone="credit">
              <b>Zero-credit variant</b>
              <p>
                Your note is saved. Add credits to enrich it, or wait for your
                daily reset.
              </p>
            </div>
            <ActionBar
              className="quick-note-actions"
              primary={<Button onClick={returnToLesson}>Back to lesson</Button>}
              secondary={[
                <AppLink
                  key="notes"
                  href="/notes"
                  className="duo-button secondary"
                >
                  Open notes
                </AppLink>,
              ]}
            />
          </div>
        )}
      </div>
    </ResponsivePanel>
  );
}
