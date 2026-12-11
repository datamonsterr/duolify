import { ActionBar, Cluster, PageHeader, Stack } from "../design/layout";
import { SubNav } from "../shell/SubNav";
import { Button } from "../design/Button";
import { Mascot } from "../../components/mascot";
import { Icon } from "../design/Icon";
import { useEffect, useState } from "react";
import { session } from "../accounts/session";
import { useMobileLayout } from "../shell/useAdaptiveLayout";
import { noteQueue, type QueuedNote } from "./note-queue";
import {
  trackExportNotes,
  trackQuickNoteDeleted,
  trackQuickNoteReviewed,
} from "../../lib/analytics";
import { AppLink } from "../../lib/navigation";
import { ModalDialog } from "../design/sheet/ModalDialog";
import { ActionFooter } from "../design/sheet/ActionFooter";
import { useUiPreferences } from "../design/localization/Preferences";
import { FormattedNote } from "./FormattedNote";
import { NoteAnchorLine, type NoteAnchorView } from "./NoteAnchorLine";
import "./notes.css";

export type QuickNoteItem = {
  id: string;
  learner_id?: string;
  action_key: string;
  course_id?: string | null;
  lesson_id?: string | null;
  slide_id?: number | null;
  slide_title?: string | null;
  source: "slide" | "lesson" | "chat";
  raw_text: string;
  status:
    | "enrichment_pending"
    | "enriching"
    | "enriched"
    | "enrichment_failed"
    | "raw_only"
    | "waiting_to_sync";
  summary?: string | null;
  /** AI formatting of a Voice note; present only while it matches the current raw text. */
  title?: string | null;
  formatted_body?: string | null;
  tags?: string[] | null;
  links?: string[] | null;
  /** Set for notes saved from tutor chat; `unavailable` once that thread was deleted. */
  chat_source?: { state: "available" | "unavailable" } | null;
  /** The Lesson moment (and region) the note was taken at. */
  anchor?: NoteAnchorView | null;
  reviewed?: boolean;
  reviewed_at?: string | null;
  version?: number;
  created_at: string;
  updated_at: string;
};

const statusBadges: Record<
  QuickNoteItem["status"],
  { label: string; tone?: string }
> = {
  waiting_to_sync: { label: "Waiting to sync", tone: "warning" },
  enrichment_pending: { label: "Enrichment pending", tone: "warning" },
  enriching: { label: "Enriching...", tone: "info" },
  enrichment_failed: { label: "Enrichment failed", tone: "danger" },
  raw_only: { label: "Raw only" },
  enriched: { label: "Enriched", tone: "credit" },
};

function generateNoteMarkdown(note: QuickNoteItem): string {
  const title =
    note.slide_title && note.slide_title.trim()
      ? note.slide_title
      : "Quick Note";
  let md = `# ${title}\n\n## Your original note\n\n${note.raw_text}\n`;
  const hasEnrichment =
    Boolean(note.summary && note.summary.trim()) ||
    Boolean(note.tags && note.tags.length > 0) ||
    Boolean(note.links && note.links.length > 0);
  if (hasEnrichment) {
    md += `\n## AI additions\n\n`;
    if (note.summary && note.summary.trim()) {
      md += `Summary: ${note.summary}\n\n`;
    }
    if (note.tags && note.tags.length > 0) {
      md += `### Tags\n${note.tags.map((t) => (t.startsWith("#") ? t : `#${t}`)).join(" ")}\n\n`;
    }
    if (note.links && note.links.length > 0) {
      md += `### Related links\n${note.links.map((l) => `- ${l}`).join("\n")}\n\n`;
    }
  }
  return md;
}

function downloadMarkdownFile(filename: string, content: string) {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function NotesPage() {
  const { t } = useUiPreferences();
  const isMobile = useMobileLayout();
  const [notes, setNotes] = useState<QuickNoteItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [filterNotReviewed, setFilterNotReviewed] = useState(false);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedCourse, setSelectedCourse] = useState<string | null>(null);
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [deleteConfirmNoteId, setDeleteConfirmNoteId] = useState<string | null>(
    null,
  );
  const [retryingId, setRetryingId] = useState<string | null>(null);

  // Edit and revision concurrency states
  const [isEditing, setIsEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [editText, setEditText] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [conflictState, setConflictState] = useState<{
    localText: string;
    remoteNote: QuickNoteItem;
  } | null>(null);
  const [conflictChoice, setConflictChoice] = useState<"local" | "remote">(
    "local",
  );

  const handleRetryEnrichment = async (noteId: string) => {
    setRetryingId(noteId);
    try {
      const updated = await session.request<QuickNoteItem>(
        `/v1/notes/${noteId}/enrich`,
        "POST",
      );
      if (updated) {
        setNotes((prev) =>
          prev.map((n) => (n.id === noteId ? { ...n, ...updated } : n)),
        );
      }
    } catch {
      // ignore retry failure
    } finally {
      setRetryingId(null);
    }
  };

  useEffect(() => {
    let cancelled = false;

    async function loadNotes() {
      const queuedItems: QuickNoteItem[] = noteQueue
        .getQueue()
        .map((item: QueuedNote) => ({
          id: item.serverNoteId ?? item.actionKey,
          action_key: item.actionKey,
          course_id: item.courseId,
          lesson_id: item.lessonId,
          slide_id: item.slideId,
          slide_title: item.slideTitle,
          source: item.source,
          anchor: item.anchor
            ? {
                playback_ms: item.anchor.playbackMs,
                rect: item.anchor.rect,
                input: item.anchor.input,
                source_state: "available" as const,
              }
            : undefined,
          raw_text: item.rawText,
          status: item.serverNoteId ? "enrichment_pending" : "waiting_to_sync",
          version: 1,
          reviewed: false,
          created_at: new Date(item.createdAt).toISOString(),
          updated_at: new Date(item.createdAt).toISOString(),
        }));

      try {
        const fetched = await session.request<
          { notes: QuickNoteItem[] } | QuickNoteItem[]
        >("/v1/notes");
        if (cancelled) return;
        const serverNotes = Array.isArray(fetched)
          ? fetched
          : (fetched?.notes ?? []);

        // Merge server notes with unsynced local queued items
        const serverActionKeys = new Set(serverNotes.map((n) => n.action_key));
        const unsyncedQueued = queuedItems.filter(
          (q) => !serverActionKeys.has(q.action_key),
        );

        const combined = [...unsyncedQueued, ...serverNotes];
        setNotes(combined);
        if (combined.length > 0 && !isMobile) {
          setSelectedNoteId((curr) => curr ?? combined[0].id);
        }
      } catch {
        if (cancelled) return;
        // On offline or error, display local queued notes
        setNotes(queuedItems);
        if (queuedItems.length > 0 && !isMobile) {
          setSelectedNoteId((curr) => curr ?? queuedItems[0].id);
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    void loadNotes();
    return () => {
      cancelled = true;
    };
  }, [isMobile]);

  useEffect(() => {
    const hasPending = notes.some(
      (n) => n.status === "enrichment_pending" || n.status === "enriching",
    );
    if (!hasPending) return;

    const timer = setInterval(() => {
      void (async () => {
        try {
          const fetched = await session.request<
            { notes: QuickNoteItem[] } | QuickNoteItem[]
          >("/v1/notes");
          const serverNotes = Array.isArray(fetched)
            ? fetched
            : (fetched?.notes ?? []);
          setNotes((prev) => {
            const serverMap = new Map(serverNotes.map((s) => [s.id, s]));
            return prev.map((n) => {
              const updated = serverMap.get(n.id);
              if (!updated) return n;
              if ((n.version ?? 1) > (updated.version ?? 1)) {
                return { ...updated, raw_text: n.raw_text, version: n.version };
              }
              return { ...n, ...updated };
            });
          });
        } catch {
          // ignore
        }
      })();
    }, 1000);

    return () => clearInterval(timer);
  }, [notes]);

  const filteredNotes = notes.filter((n) => {
    if (filterNotReviewed && (n.reviewed || n.reviewed_at)) return false;
    if (selectedCourse && n.course_id !== selectedCourse) return false;
    if (selectedTag && !n.tags?.includes(selectedTag)) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      const matchText = n.raw_text.toLowerCase().includes(q);
      const matchTitle = n.slide_title?.toLowerCase().includes(q) ?? false;
      const matchSummary = n.summary?.toLowerCase().includes(q) ?? false;
      const matchTags =
        n.tags?.some((t) => t.toLowerCase().includes(q)) ?? false;
      if (!matchText && !matchTitle && !matchSummary && !matchTags)
        return false;
    }
    return true;
  });

  const selectedNote = isMobile
    ? (filteredNotes.find((n) => n.id === selectedNoteId) ?? null)
    : (filteredNotes.find((n) => n.id === selectedNoteId) ??
      filteredNotes[0] ??
      null);

  const clearAllFilters = () => {
    setSearchQuery("");
    setFilterNotReviewed(false);
    setSelectedTag(null);
    setSelectedCourse(null);
  };

  const hasActiveFilters = Boolean(
    searchQuery.trim() || filterNotReviewed || selectedTag || selectedCourse,
  );

  // Edit handling
  const handleStartEdit = () => {
    if (!selectedNote) return;
    setIsEditing(true);
    setEditText(selectedNote.raw_text);
    setEditError(null);
    setConflictState(null);
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setEditError(null);
    setConflictState(null);
  };

  const handleSaveEdit = async () => {
    if (!selectedNote) return;
    if (!editText.trim()) {
      setEditError("Note text cannot be empty.");
      return;
    }
    if (editText.length > 2000) {
      setEditError("Note text exceeds 2000 characters.");
      return;
    }

    setSavingEdit(true);
    setEditError(null);
    try {
      const updated = await session.request<QuickNoteItem>(
        `/v1/notes/${selectedNote.id}`,
        "PATCH",
        {
          raw_text: editText,
          expected_version: selectedNote.version ?? 1,
        },
      );
      if (updated) {
        setNotes((prev) =>
          prev.map((n) =>
            n.id === selectedNote.id ? { ...n, ...updated } : n,
          ),
        );
      } else {
        setNotes((prev) =>
          prev.map((n) =>
            n.id === selectedNote.id
              ? {
                  ...n,
                  raw_text: editText,
                  version: (n.version ?? 1) + 1,
                  updated_at: new Date().toISOString(),
                }
              : n,
          ),
        );
      }
      setIsEditing(false);
      setConflictState(null);
    } catch (err: unknown) {
      const errorObj = err as {
        status?: number;
        message?: string;
        serverNote?: QuickNoteItem;
      };
      if (
        errorObj?.status === 409 ||
        errorObj?.message?.includes("Conflict") ||
        errorObj?.message?.includes("conflict") ||
        errorObj?.serverNote
      ) {
        const remoteNote = errorObj?.serverNote ?? {
          ...selectedNote,
          raw_text: errorObj?.serverNote?.raw_text ?? selectedNote.raw_text,
          version: (selectedNote.version ?? 1) + 1,
        };
        setConflictState({
          localText: editText,
          remoteNote,
        });
        setConflictChoice("local");
      } else {
        setEditError(errorObj?.message ?? "Failed to save note");
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleResolveConflict = async () => {
    if (!conflictState || !selectedNote) return;
    if (conflictChoice === "remote") {
      setNotes((prev) =>
        prev.map((n) =>
          n.id === selectedNote.id ? { ...n, ...conflictState.remoteNote } : n,
        ),
      );
      setConflictState(null);
      setIsEditing(false);
      return;
    }

    // Keep local version: submit edit with latest version
    setSavingEdit(true);
    try {
      const updated = await session.request<QuickNoteItem>(
        `/v1/notes/${selectedNote.id}`,
        "PATCH",
        {
          raw_text: conflictState.localText,
          expected_version:
            conflictState.remoteNote.version ?? (selectedNote.version ?? 1) + 1,
        },
      );
      if (updated) {
        setNotes((prev) =>
          prev.map((n) =>
            n.id === selectedNote.id ? { ...n, ...updated } : n,
          ),
        );
      } else {
        setNotes((prev) =>
          prev.map((n) =>
            n.id === selectedNote.id
              ? {
                  ...n,
                  raw_text: conflictState.localText,
                  version: (conflictState.remoteNote.version ?? 1) + 1,
                  updated_at: new Date().toISOString(),
                }
              : n,
          ),
        );
      }
      setConflictState(null);
      setIsEditing(false);
    } catch (err: unknown) {
      const errorObj = err as { message?: string };
      setEditError(errorObj?.message ?? "Failed to resolve conflict");
    } finally {
      setSavingEdit(false);
    }
  };

  // Mark reviewed handling
  const handleMarkReviewed = async (noteId: string) => {
    try {
      const updated = await session.request<QuickNoteItem>(
        `/v1/notes/${noteId}/review`,
        "POST",
      );
      trackQuickNoteReviewed(noteId);
      if (updated) {
        setNotes((prev) =>
          prev.map((n) =>
            n.id === noteId
              ? {
                  ...n,
                  ...updated,
                  reviewed: true,
                  reviewed_at: updated.reviewed_at ?? new Date().toISOString(),
                }
              : n,
          ),
        );
      } else {
        setNotes((prev) =>
          prev.map((n) =>
            n.id === noteId
              ? { ...n, reviewed: true, reviewed_at: new Date().toISOString() }
              : n,
          ),
        );
      }
    } catch {
      trackQuickNoteReviewed(noteId);
      setNotes((prev) =>
        prev.map((n) =>
          n.id === noteId
            ? { ...n, reviewed: true, reviewed_at: new Date().toISOString() }
            : n,
        ),
      );
    }
  };

  // Markdown export handling
  const handleExportMarkdown = async (note: QuickNoteItem) => {
    trackExportNotes();
    try {
      const md = await session.request<string>(
        `/v1/notes/${note.id}/export`,
        "GET",
      );
      if (typeof md === "string" && md.trim()) {
        downloadMarkdownFile(`note-${note.id}.md`, md);
        return;
      }
    } catch {
      // Fallback to client-side format
    }
    downloadMarkdownFile(`note-${note.id}.md`, generateNoteMarkdown(note));
  };

  // Delete note handling
  const handleDeleteNote = async (noteId: string) => {
    try {
      await session.request(`/v1/notes/${noteId}`, "DELETE");
    } catch {
      // Proceed to update state
    }
    trackQuickNoteDeleted(noteId);
    setNotes((prev) => prev.filter((n) => n.id !== noteId));
    if (selectedNoteId === noteId) {
      setSelectedNoteId(null);
    }
    setIsEditing(false);
    setConflictState(null);
  };

  const reviewed = Boolean(selectedNote?.reviewed || selectedNote?.reviewed_at);

  return (
    <div className="notes-container">
      {(!isMobile || !selectedNoteId) && (
        <Stack className="notes-sidebar">
          <PageHeader title="Quick notes" />
          <SubNav section="notes" current="notes" />
          <label>
            <span className="sr-only">Search notes</span>
            <input
              className="notes-field"
              placeholder="Search your notes"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </label>

          <Cluster>
            <button
              type="button"
              className="notes-filter"
              aria-pressed={!hasActiveFilters}
              onClick={clearAllFilters}
            >
              All
            </button>
            <button
              type="button"
              className="notes-filter"
              aria-pressed={filterNotReviewed}
              onClick={() => setFilterNotReviewed(!filterNotReviewed)}
            >
              Not reviewed
            </button>
          </Cluster>

          <span className="notes-meta" role="status">
            {filteredNotes.length}{" "}
            {filteredNotes.length === 1 ? "note" : "notes"}
            {hasActiveFilters && (
              <>
                {" · "}
                <button
                  type="button"
                  className="notes-text-button"
                  onClick={clearAllFilters}
                >
                  Clear filters
                </button>
              </>
            )}
          </span>

          {!loading && notes.length === 0 && (
            <Stack className="notes-empty">
              <span className="notes-empty-icon">
                <Icon name="note" />
              </span>
              <h2 className="notes-empty-title">
                Keep an idea from your next lesson
              </h2>
              <Cluster
                align="center"
                justify="center"
                className="notes-guide-line"
              >
                <Mascot state="idle" size={40} labelled />
                <p>
                  Tap Quick note in any slide. Your words are saved even without
                  credits.
                </p>
              </Cluster>
              <AppLink
                href="/courses"
                className="duo-button primary notes-button"
              >
                Go to lesson
              </AppLink>
            </Stack>
          )}

          {!loading && notes.length > 0 && filteredNotes.length === 0 && (
            <Stack className="notes-empty" gap={2}>
              <b>No notes match</b>
              <span className="notes-meta">
                0 notes match{" "}
                {searchQuery ? `“${searchQuery}”` : "the selected filters"} ·{" "}
                <button
                  type="button"
                  className="notes-text-button"
                  onClick={clearAllFilters}
                >
                  Clear filters to see more notes
                </button>
              </span>
            </Stack>
          )}

          <Stack gap={2} className="notes-list">
            {filteredNotes.map((note) => {
              const isReviewed = Boolean(note.reviewed || note.reviewed_at);
              const status = statusBadges[note.status];
              return (
                <button
                  key={note.id}
                  type="button"
                  className="notes-list-entry"
                  data-selected={selectedNote?.id === note.id || undefined}
                  aria-label={`${note.slide_title && note.slide_title.trim() ? `${note.slide_title}: ` : ""}${note.raw_text}`}
                  onClick={() => {
                    setSelectedNoteId(note.id);
                    setIsEditing(false);
                    setConflictState(null);
                  }}
                >
                  <b>{note.raw_text}</b>
                  <span className="notes-meta">
                    {note.slide_title && note.slide_title.trim()
                      ? note.slide_title
                      : note.source === "chat"
                        ? note.chat_source?.state === "unavailable"
                          ? "From tutor chat · source unavailable"
                          : "From tutor chat"
                        : "From lesson"}
                  </span>
                  <Cluster gap={1}>
                    <span className="notes-badge" data-tone={status.tone}>
                      {status.label}
                    </span>
                    <span
                      className="notes-badge"
                      data-tone={isReviewed ? "success" : undefined}
                    >
                      {isReviewed ? "Reviewed" : "Not reviewed"}
                    </span>
                  </Cluster>
                </button>
              );
            })}
          </Stack>
        </Stack>
      )}

      {(!isMobile || selectedNoteId) && (
        <Stack gap={4} className="notes-detail">
          {isMobile && selectedNoteId && (
            <Cluster>
              <button
                type="button"
                className="duo-button secondary notes-button"
                onClick={() => {
                  setSelectedNoteId(null);
                  setIsEditing(false);
                  setConflictState(null);
                }}
              >
                <Icon name="back" className="notes-back-icon" /> Back to notes
              </button>
            </Cluster>
          )}

          {selectedNote ? (
            <>
              {conflictState && (
                <Stack className="notes-box notes-conflict" role="alert">
                  <div>
                    <b>This note changed on another device</b>
                    <p>
                      Pick which version to keep. Nothing is lost until you
                      choose.
                    </p>
                  </div>

                  <Stack gap={2}>
                    <label className="notes-conflict-choice">
                      <input
                        type="radio"
                        name="conflict_resolution"
                        checked={conflictChoice === "local"}
                        onChange={() => setConflictChoice("local")}
                      />
                      <span>
                        <b>This device</b>
                        <span className="notes-conflict-text">
                          {conflictState.localText}
                        </span>
                      </span>
                    </label>
                    <label className="notes-conflict-choice">
                      <input
                        type="radio"
                        name="conflict_resolution"
                        checked={conflictChoice === "remote"}
                        onChange={() => setConflictChoice("remote")}
                      />
                      <span>
                        <b>Other device</b>
                        <span className="notes-conflict-text">
                          {conflictState.remoteNote.raw_text}
                        </span>
                      </span>
                    </label>
                  </Stack>

                  <Cluster>
                    <button
                      type="button"
                      className="duo-button primary notes-button"
                      onClick={handleResolveConflict}
                      disabled={savingEdit}
                    >
                      Keep selected
                    </button>
                  </Cluster>
                </Stack>
              )}

              <FormattedNote
                note={selectedNote}
                showOriginal={showOriginal}
                onToggle={() => setShowOriginal((v) => !v)}
              />
              {(!selectedNote.formatted_body || showOriginal || isEditing) && (
                <div className="note-card">
                  <Cluster justify="between">
                    <b>Your original note</b>
                    {!isEditing && (
                      <button
                        type="button"
                        className="duo-button secondary notes-button"
                        onClick={handleStartEdit}
                      >
                        Edit
                      </button>
                    )}
                  </Cluster>

                  {isEditing ? (
                    <Stack gap={2}>
                      <textarea
                        className="notes-field"
                        aria-label="Edit note text"
                        value={editText}
                        onChange={(e) => setEditText(e.target.value)}
                        maxLength={2000}
                        rows={5}
                      />
                      <Cluster justify="between">
                        <span className="notes-meta">
                          {editText.length} / 2,000
                        </span>
                        {editError && (
                          <span className="notes-error">{editError}</span>
                        )}
                      </Cluster>
                      <Cluster>
                        <button
                          type="button"
                          className="duo-button primary notes-button"
                          disabled={savingEdit}
                          onClick={handleSaveEdit}
                        >
                          {savingEdit ? "Saving..." : "Save changes"}
                        </button>
                        <button
                          type="button"
                          className="duo-button secondary notes-button"
                          disabled={savingEdit}
                          onClick={handleCancelEdit}
                        >
                          Cancel
                        </button>
                      </Cluster>
                    </Stack>
                  ) : (
                    <>
                      <p className="notes-raw">{selectedNote.raw_text}</p>
                      <span className="notes-source">
                        From:{" "}
                        {selectedNote.slide_title &&
                        selectedNote.slide_title.trim()
                          ? selectedNote.slide_title
                          : selectedNote.source === "chat"
                            ? selectedNote.chat_source?.state === "unavailable"
                              ? "Tutor chat · source unavailable"
                              : "Tutor chat"
                            : "Lesson"}
                      </span>
                      {selectedNote.anchor && (
                        <NoteAnchorLine
                          anchor={selectedNote.anchor}
                          courseId={selectedNote.course_id}
                          lessonId={selectedNote.lesson_id}
                          slideId={selectedNote.slide_id}
                          slideTitle={selectedNote.slide_title}
                        />
                      )}
                    </>
                  )}
                </div>
              )}

              {/* Formatted Voice notes can finish enriching without extra content. */}
              {!(
                selectedNote.status === "enriched" &&
                !selectedNote.summary &&
                !selectedNote.tags?.length &&
                !selectedNote.links?.length
              ) && (
                <Stack className="notes-box notes-enrichment">
                  <b>AI additions</b>
                  {selectedNote.status === "enrichment_failed" ? (
                    <Stack gap={2} className="notes-box notes-enrichment-error">
                      <p>
                        Couldn't add the AI summary. Your note is safe. No
                        credits were charged.
                      </p>
                      <Cluster>
                        <button
                          type="button"
                          className="duo-button secondary notes-button"
                          disabled={retryingId === selectedNote.id}
                          onClick={() =>
                            void handleRetryEnrichment(selectedNote.id)
                          }
                        >
                          {
                            retryingId === selectedNote.id
                              ? "Retrying..."
                              : "Retry enrichment · 2 credits" /* @noncommercial-number */
                          }
                        </button>
                      </Cluster>
                    </Stack>
                  ) : selectedNote.summary ? (
                    <>
                      <p>
                        <b>Summary:</b> {selectedNote.summary}
                      </p>
                      {!!selectedNote.tags?.length && (
                        <Cluster>
                          {selectedNote.tags.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              className="notes-filter"
                              onClick={() => setSelectedTag(tag)}
                            >
                              #{tag}
                            </button>
                          ))}
                        </Cluster>
                      )}
                      {!!selectedNote.links?.length && (
                        <Stack gap={1}>
                          <b className="notes-meta">Related:</b>
                          <Cluster>
                            {selectedNote.links.map((link) => (
                              <AppLink
                                key={link}
                                href="/courses"
                                className="notes-badge"
                                data-tone="info"
                              >
                                Lesson {link}
                              </AppLink>
                            ))}
                          </Cluster>
                        </Stack>
                      )}
                    </>
                  ) : selectedNote.status === "enriching" ? (
                    <p>Enriching note with AI summary and tags...</p>
                  ) : selectedNote.status === "raw_only" ? (
                    <p>Raw note saved without AI enrichment.</p>
                  ) : (
                    <p>
                      Enrichment pending. The AI summary and tags appear here
                      once enriched.
                    </p>
                  )}
                </Stack>
              )}

              <ActionBar
                primary={
                  reviewed ? undefined : (
                    <Button
                      className="notes-button"
                      onClick={() => void handleMarkReviewed(selectedNote.id)}
                    >
                      Mark reviewed
                    </Button>
                  )
                }
                secondary={[
                  <Button
                    key="export"
                    variant="secondary"
                    className="notes-button"
                    onClick={() => void handleExportMarkdown(selectedNote)}
                  >
                    Export Markdown
                  </Button>,
                ]}
                overflow={[
                  <button
                    key="delete"
                    type="button"
                    className="notes-delete"
                    onClick={() => setDeleteConfirmNoteId(selectedNote.id)}
                  >
                    {t("notes.delete")}
                  </button>,
                ]}
              />
              {deleteConfirmNoteId === selectedNote.id && (
                <ModalDialog
                  onClose={() => setDeleteConfirmNoteId(null)}
                  aria-labelledby="note-delete-title"
                  aria-describedby="note-delete-description"
                >
                  <h3 id="note-delete-title">
                    {t("notes.delete_confirm_title")}
                  </h3>
                  <p id="note-delete-description">
                    {t("notes.delete_confirm_body")}
                  </p>
                  <ActionFooter>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setDeleteConfirmNoteId(null)}
                    >
                      {t("notes.cancel")}
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger"
                      onClick={async () => {
                        await handleDeleteNote(selectedNote.id);
                        setDeleteConfirmNoteId(null);
                      }}
                    >
                      {t("notes.delete_confirm")}
                    </button>
                  </ActionFooter>
                </ModalDialog>
              )}
            </>
          ) : (
            notes.length > 0 && (
              <p className="notes-meta">Select a note to view its details.</p>
            )
          )}
        </Stack>
      )}
    </div>
  );
}
