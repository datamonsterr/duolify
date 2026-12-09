import { LessonEstimateChip } from "./LessonEstimateChip";
import type { LessonLength } from "./lessonLength";
import { useEffect, useRef, useState } from "react";
import { Button } from "../design/Button";
import { OutlineChat } from "./OutlineChat";
import { useUiPreferences } from "../design/localization/Preferences";
import type { MessageId } from "../design/localization/messages";
import { ResponsivePanel } from "../design/sheet/ResponsivePanel";
import {
  OutlineEditor,
  type Outline,
  type OutlineSnapshot,
} from "../design/chat/OutlineEditor";
import {
  conflictFrom,
  outlineApi,
  validOutline,
  readWorkingOutline,
  writeWorkingOutline,
  type ClarifyingQuestion,
  type ConfirmedOutline,
  type OutlineConflict,
  type OutlineDraft,
  type OutlineService,
} from "./outline";

export function CourseOutline({
  briefRevision,
  lessonLength,
  visible = true,
  initialValue,
  initialDraft,
  onBack,
  onSaved,
  onConfirmed,
  service = outlineApi,
  questions = [],
}: {
  briefRevision: string;
  /** The brief's lesson length, for the Credit estimate shown before confirming. */
  lessonLength?: LessonLength;
  /** Whether the preview currently exposes this outline to the learner. */
  visible?: boolean;
  initialValue: Outline;
  initialDraft?: OutlineDraft;
  onBack: () => void;
  onSaved?: (draft: OutlineDraft) => void;
  onConfirmed?: (snapshot: ConfirmedOutline) => void;
  service?: OutlineService;
  // The preview's clarifying questions (LQ-4), shown in the outline chat.
  questions?: ClarifyingQuestion[] | null;
}) {
  const { t, number } = useUiPreferences();
  const currentQuestions = questions ?? [];
  const [working] = useState(() => readWorkingOutline(briefRevision));
  const [draft, setDraft] = useState(working ? working.draft : initialDraft);
  const [value, setValue] = useState(
    working?.value ?? initialDraft?.outline ?? initialValue,
  );
  const [history, setHistory] = useState<OutlineSnapshot[]>(
    working?.history ?? initialDraft?.history ?? [],
  );
  const [dirty, setDirty] = useState(!!working || !initialDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState<MessageId>();
  const [confirmed, setConfirmed] = useState(
    working ? null : initialDraft?.confirmed,
  );
  const [conflict, setConflict] = useState<OutlineConflict>();
  const [epoch, setEpoch] = useState(0);
  const [chatPanelVisible, setChatPanelVisible] = useState(false);
  const [clarificationPending, setClarificationPending] = useState(false);
  function loadDraft(next: OutlineDraft) {
    setDraft(next);
    setValue(next.outline);
    setHistory(next.history);
    setDirty(false);
    setConfirmed(next.confirmed);
    setError("");
    setEpoch((current) => current + 1);
    onSaved?.(next);
  }
  useEffect(() => {
    writeWorkingOutline(
      briefRevision,
      dirty ? { value, history, draft } : undefined,
    );
  }, [briefRevision, dirty, value, history, draft]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  async function persist(confirm = false) {
    if (
      busy ||
      clarificationPending ||
      conflict ||
      !validOutline(value, confirm)
    )
      return false;
    setBusy(true);
    setError("");
    setStatus(undefined);
    try {
      const saved = !draft
        ? await service.create(briefRevision, value, history)
        : dirty
          ? await service.save(draft, value, history)
          : draft;
      setDraft(saved);
      setDirty(false);
      onSaved?.(saved);
      setStatus("outline.saved");
      if (confirm) {
        const snapshot = await service.confirm(saved, questions);
        setConfirmed(snapshot);
        onConfirmed?.(snapshot);
        setStatus("outline.confirmed");
      }
      return true;
    } catch (e) {
      const branches = conflictFrom(e);
      if (branches) {
        setConflict(branches);
        setError(t("outline.conflict"));
      } else
        setError(
          e instanceof Error
            ? `${e.message} ${t("outline.edits_kept")}`
            : t("outline.save_error"),
        );
    } finally {
      setBusy(false);
    }
  }
  // The questions are answered in the outline chat, which needs a saved draft. Saving the
  // untouched sample is free, so it happens once when there is something to ask.
  // A new preview (new questions) asks again; the same questions never save twice.
  const asked = useRef<string>(undefined);
  const autoSaveInFlight = useRef(false);
  const autoSaveAttempts = useRef({ key: "", count: 0 });
  const questionsKey = JSON.stringify(questions);
  useEffect(() => {
    if (asked.current === questionsKey) return;
    if (autoSaveAttempts.current.key !== questionsKey)
      autoSaveAttempts.current = { key: questionsKey, count: 0 };
    if (
      currentQuestions.length > 0 &&
      !draft &&
      !autoSaveInFlight.current &&
      autoSaveAttempts.current.count < 2
    )
      setTimeout(() => {
        if (autoSaveInFlight.current || asked.current === questionsKey) return;
        autoSaveInFlight.current = true;
        autoSaveAttempts.current.count++;
        void persist()
          .then((saved) => {
            if (saved) asked.current = questionsKey;
          })
          .finally(() => {
            autoSaveInFlight.current = false;
          });
      }, 0);
  });
  const [unanswered, setUnanswered] = useState(0);
  async function recover(next: OutlineDraft) {
    if (busy || clarificationPending) return;
    setBusy(true);
    try {
      const selected = await service.save(next, next.outline, next.history);
      setDraft(selected);
      setValue(selected.outline);
      setHistory(selected.history);
      setDirty(false);
      setConfirmed(selected.confirmed);
      setConflict(undefined);
      setError("");
      setStatus("outline.recovery_loaded");
      setEpoch(epoch + 1);
      onSaved?.(selected);
    } catch (e) {
      const branches = conflictFrom(e);
      if (branches) setConflict(branches);
      setError(t("outline.recovery_error"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="course-outline" aria-label={t("outline.sample_editor")}>
      <h2>{t("outline.sample_title")}</h2>
      <p className="sample-badge">{t("outline.sample_badge")}</p>
      <p>{t("outline.sample_description", { count: number(50) })}</p>
      {error && <p role="alert">{error}</p>}
      {conflict && (
        <div aria-label={t("outline.recover")}>
          {(
            [
              ["outline.newer_saved", "outline.use_newer", conflict.current],
              [
                "outline.recovery_copy",
                "outline.use_recovery",
                conflict.recovery,
              ],
            ] as const
          ).map(([label, action, branch]) => (
            <div key={branch.id}>
              <details>
                <summary>
                  {t("outline.recovery_revision", {
                    label: t(label),
                    revision: branch.revision,
                  })}
                </summary>
                <ol>
                  {branch.outline.map((unit) => (
                    <li key={unit.id}>
                      {unit.title}
                      <ol>
                        {unit.lessons.map((lesson) => (
                          <li key={lesson.id}>
                            {lesson.title}: {lesson.goal}
                          </li>
                        ))}
                      </ol>
                    </li>
                  ))}
                </ol>
              </details>
              <Button
                disabled={busy || clarificationPending}
                onClick={() => void recover(branch)}
              >
                {t(action)}
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="outline-workspace">
        <div>
          <fieldset disabled={busy || clarificationPending || !!conflict}>
            <legend className="guided-sr-only">
              {t("outline.sample_edit")}
            </legend>
            <OutlineEditor
              key={epoch}
              persistent
              initialValue={value}
              initialHistory={history}
              onChange={(next, stack) => {
                setValue(next);
                setHistory(stack);
                setDirty(true);
                setConfirmed(null);
                setStatus(undefined);
              }}
            />
            {!validOutline(value) && (
              <p role="alert">{t("outline.save_validation")}</p>
            )}
            <div className="outline-actions">
              <Button
                disabled={!dirty || !validOutline(value)}
                onClick={() => void persist()}
              >
                {t("outline.save")}
              </Button>
              <Button
                disabled={!validOutline(value, true)}
                onClick={() => void persist(true)}
              >
                {t("outline.confirm")}
              </Button>
              <LessonEstimateChip
                lessonLength={lessonLength ?? "medium"}
                surface="outline_confirm"
              />
              <Button variant="quiet" onClick={onBack}>
                {t("outline.back_to_outline")}
              </Button>
            </div>
          </fieldset>
        </div>
        {draft && (
          <ResponsivePanel
            title={t("outline.chat_title")}
            triggerLabel={t("outline.chat_open")}
            sheetId="outline_chat"
            alwaysVisible={currentQuestions.length > 0}
            onVisibilityChange={setChatPanelVisible}
            hint={
              unanswered > 0
                ? t("outline.clarify.badge", { count: unanswered })
                : undefined
            }
          >
            <OutlineChat
              key={draft.id}
              draft={draft}
              dirty={dirty || busy || !!conflict}
              questions={currentQuestions}
              visible={visible && chatPanelVisible}
              onOpenQuestions={setUnanswered}
              onClarificationPending={setClarificationPending}
              onDraft={loadDraft}
              onReload={async () => {
                const latest = await service.latest(briefRevision);
                if (!latest) throw new Error(t("outline.reload_error"));
                loadDraft(latest);
              }}
            />
          </ResponsivePanel>
        )}
      </div>
      <p role="status">
        {t(
          busy
            ? "outline.saving"
            : status || (dirty ? "outline.unsaved" : "outline.saved_loaded"),
        )}
      </p>
      {confirmed && (
        <p>
          {t("outline.confirmed_revision", {
            revision: confirmed.revision,
            count: confirmed.outline.length,
          })}
        </p>
      )}
    </section>
  );
}
