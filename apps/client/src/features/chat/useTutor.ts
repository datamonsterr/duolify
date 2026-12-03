import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { session } from "../accounts/session";
import type { WalletResponse } from "../credits/types";
import {
  TutorApiError,
  type PersonaRoster,
  type SpeakerKey,
  type TutorPersona,
  TutorStreamError,
  type LessonRef,
  type ReplyClass,
  type TutorQuote,
  type ThreadResponse,
  type TutorService,
  type RegionAsk,
  type TutorAnchor,
} from "./tutor";

export type ChatMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status: "complete" | "interrupted" | "stopped" | "streaming";
  /** Typed end reason of an interrupted reply, e.g. `idle_timeout`. */
  reason?: string;
  /** The tutor pinned for this reply; history never changes when the selection does. */
  tutor?: TutorPersona;
  /** Set when the question was about a region of a Slide. */
  anchor?: TutorAnchor;
};
/** Save-as-note progress for one reply, kept by message id. */
export type SaveState =
  | { state: "saving" }
  | { state: "error" }
  | { state: "saved"; pending: boolean; truncated: boolean };
export type Notice =
  | { kind: "credits"; nextGrantAt?: string }
  | { kind: "failed" }
  | { kind: "stale" }
  | { kind: "stopped" }
  | { kind: "load" };
/** A free, typed refusal because the course context does not fit the standard bound. */
export type ContextBlock =
  | { kind: "approval"; required?: number; limit?: number; key: string }
  | { kind: "too_large"; key: string };
export type Phase = "idle" | "sending" | "streaming";
type QuoteState = {
  quote: TutorQuote;
  cls: ReplyClass;
  message: string;
};
type Pending = { key: string; quote: QuoteState; sameSend: boolean };

const quoteDelay = 300;
const draftKey = (courseId: string) =>
  `tutor-draft:${session.current()?.id ?? ""}:${courseId}`;
function readDraft(courseId: string) {
  try {
    return sessionStorage.getItem(draftKey(courseId)) ?? "";
  } catch {
    return "";
  }
}
const speakerKey = (courseId: string, lessonId?: string) =>
  `tutor-speaker:${session.current()?.id ?? ""}:${courseId}:${lessonId ?? "course"}`;
function readSpeaker(courseId: string, lessonId?: string): SpeakerKey {
  try {
    const value = sessionStorage.getItem(speakerKey(courseId, lessonId));
    if (value === "supporter" || value === "supporter_2") return value;
  } catch {
    /* Selection falls back to the main guide. */
  }
  return "guide";
}
function writeSpeaker(
  courseId: string,
  lessonId: string | undefined,
  v: SpeakerKey,
) {
  try {
    if (v === "guide")
      sessionStorage.removeItem(speakerKey(courseId, lessonId));
    else sessionStorage.setItem(speakerKey(courseId, lessonId), v);
  } catch {
    /* The in-memory selection still applies. */
  }
}
export type PersonaState =
  | { state: "none" }
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; roster: PersonaRoster };
function writeDraft(courseId: string, value: string) {
  try {
    if (value) sessionStorage.setItem(draftKey(courseId), value);
    else sessionStorage.removeItem(draftKey(courseId));
  } catch {
    /* The mounted composer keeps the text when storage is unavailable. */
  }
}
export function lastIndex<T>(items: T[], test: (item: T) => boolean) {
  for (let i = items.length - 1; i >= 0; i--) if (test(items[i])) return i;
  return -1;
}
function contextBlock(error: unknown, key: string): ContextBlock | undefined {
  if (!(error instanceof TutorApiError) || error.status !== 422) return;
  if (error.message === "context_too_large") return { kind: "too_large", key };
  if (error.message === "context_approval_required")
    return {
      kind: "approval",
      key,
      required: error.details.required_tokens,
      limit: error.details.standard_limit_tokens,
    };
}
/** The optional trailing arguments of a quote: none outside a Lesson, the region only with one. */
const quoteTail = (
  ref?: LessonRef,
  region?: RegionAsk,
): [LessonRef?, RegionAsk?] => (ref ? (region ? [ref, region] : [ref]) : []);
const fresh = (q?: QuoteState) =>
  !!q && Date.parse(q.quote.expires_at) > Date.now() + 5000;
let localId = 0;
const nextId = () => `local-${++localId}`;

export function useTutor(
  courseId: string,
  service: TutorService,
  on: boolean,
  lesson?: LessonRef,
  region?: RegionAsk,
) {
  // The slide may change while the sheet is closed, never while the quote is being built.
  const lessonId = lesson?.lesson_id,
    slideIndex = lesson?.slide_index,
    questionId = lesson?.question_id;
  const ref = useMemo<LessonRef | undefined>(
    () =>
      lessonId === undefined || slideIndex === undefined
        ? undefined
        : {
            lesson_id: lessonId,
            slide_index: slideIndex,
            ...(questionId ? { question_id: questionId } : {}),
          },
    [lessonId, slideIndex, questionId],
  );
  // A region is part of the quote: keep one stable object per rectangle.
  const regionKey = region
    ? [
        region.rect.x,
        region.rect.y,
        region.rect.w,
        region.rect.h,
        region.at_ms,
        region.input,
      ].join(",")
    : "";
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const regionRef = useMemo(() => (ref ? region : undefined), [regionKey, ref]);
  const [draft, setDraftState] = useState(() => readDraft(courseId));
  const [cls, setCls] = useState<ReplyClass>("short");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [threadId, setThreadId] = useState<string>();
  const [wallet, setWallet] = useState<WalletResponse>();
  const [quote, setQuote] = useState<QuoteState>();
  const [settled, setSettled] = useState<string>();
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  const saving = useRef(new Set<string>());
  const [phase, setPhase] = useState<Phase>("idle");
  const [notice, setNotice] = useState<Notice>();
  const [block, setBlock] = useState<ContextBlock>();
  const [approved, setApproved] = useState<string>();
  const [online, setOnline] = useState(() => navigator.onLine);
  const [loaded, setLoaded] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const pending = useRef<Pending | null>(null);
  const lock = useRef(false);
  const keyRef = useRef<string | undefined>(undefined);
  const quoteSeq = useRef(0);
  const threadRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    threadRef.current = threadId;
  }, [threadId]);
  // Closing the sheet ends an open stream; the server keeps the written prefix.
  useEffect(() => () => abort.current?.abort(), []);

  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  const refreshWallet = useCallback(async () => {
    try {
      setWallet(await service.wallet());
    } catch {
      /* The last known balance stays on screen. */
    }
  }, [service]);
  const applyThread = useCallback((response: ThreadResponse) => {
    setThreadId(response.thread?.id);
    setMessages(
      response.messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        status: m.status,
        ...(m.tutor ? { tutor: m.tutor } : {}),
        ...(m.anchor ? { anchor: m.anchor } : {}),
      })),
    );
    setNotice((n) => (n?.kind === "load" ? undefined : n));
    setLoaded(true);
  }, []);
  const [attempt, setAttempt] = useState(0);
  const [personaTry, setPersonaTry] = useState(0);
  const [roster, setRoster] = useState<PersonaState>({
    state: service.personas ? "loading" : "none",
  });
  const [speaker, setSpeakerState] = useState<SpeakerKey>(() =>
    readSpeaker(courseId, lessonId),
  );
  const speakerRef = useRef(speaker);
  const setSpeaker = (value: SpeakerKey) => {
    speakerRef.current = value;
    setSpeakerState(value);
    writeSpeaker(courseId, lessonId, value);
  };
  // The roster is the server's resolved Cast; it is read again whenever the picker asks for a refresh.
  useEffect(() => {
    if (!on || !service.personas) return;
    let live = true;
    service.personas(courseId, lessonId).then(
      (value) => {
        if (!live) return;
        setRoster({ state: "ready", roster: value });
        const chosen = value.tutors.find(
          (t) => t.speaker_key === speakerRef.current,
        );
        if (!chosen?.available && speakerRef.current !== "guide") {
          speakerRef.current = "guide";
          setSpeakerState("guide");
          writeSpeaker(courseId, lessonId, "guide");
        }
      },
      () => {
        if (live) setRoster({ state: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, [on, courseId, lessonId, service, personaTry]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    service.wallet().then(
      (value) => {
        if (live) setWallet(value);
      },
      () => {
        /* The last known balance stays on screen. */
      },
    );
    return () => {
      live = false;
    };
  }, [on, service]);
  useEffect(() => {
    if (!on || loaded) return;
    let live = true;
    service.thread(courseId).then(
      (response) => {
        if (live) applyThread(response);
      },
      () => {
        if (live) setNotice({ kind: "load" });
      },
    );
    return () => {
      live = false;
    };
  }, [on, loaded, attempt, courseId, service, applyThread]);

  const setDraft = (value: string) => {
    setDraftState(value);
    writeDraft(courseId, value);
  };

  // One estimate per (class, message). It is requested while the learner types,
  // and replaced whenever either changes or it expires.
  const text = draft.trim();
  const key = `${cls}:${text}`;
  useEffect(() => {
    if (!on || phase !== "idle" || !online || !text) {
      quoteSeq.current++;
      return;
    }
    if (quote && quote.cls === cls && quote.message === text && fresh(quote))
      return;
    if (block?.key === key) return;
    const seq = ++quoteSeq.current;
    const timer = setTimeout(() => {
      service
        .quote(
          courseId,
          cls,
          text,
          approved === key,
          ...quoteTail(ref, regionRef),
        )
        .then((q) => {
          if (seq === quoteSeq.current) {
            setBlock(undefined);
            setQuote({ quote: q, cls, message: text });
          }
        })
        .catch((error) => {
          if (seq !== quoteSeq.current) return;
          setQuote(undefined);
          setBlock(contextBlock(error, key));
        })
        .finally(() => {
          if (seq === quoteSeq.current) setSettled(`${cls}:${text}`);
        });
    }, quoteDelay);
    return () => clearTimeout(timer);
  }, [
    on,
    phase,
    online,
    text,
    cls,
    courseId,
    service,
    quote,
    block,
    approved,
    key,
    ref,
    regionRef,
  ]);

  const current =
    quote && quote.cls === cls && quote.message === text && fresh(quote)
      ? quote
      : undefined;

  const blocked = block?.key === key ? block : undefined;
  const quoting =
    on &&
    !blocked &&
    online &&
    phase === "idle" &&
    !!text &&
    !current &&
    settled !== `${cls}:${text}`;
  const loading = on && !loaded && phase === "idle" && notice?.kind !== "load";

  const deliver = useCallback(
    async (message: string, reply: ReplyClass, retry?: Pending) => {
      if (lock.current) return;
      lock.current = true;
      setPhase("sending");
      setNotice(undefined);
      const controller = new AbortController();
      abort.current = controller;
      const assistantId = nextId();
      const userId = nextId();
      let opened = false;
      let received = "";
      const update = (patch: Partial<ChatMessage>) =>
        setMessages((all) =>
          all.map((m) => (m.id === assistantId ? { ...m, ...patch } : m)),
        );
      let attempt: Pending | undefined = retry;
      try {
        if (!attempt) {
          const state: QuoteState =
            current && current.cls === reply && current.message === message
              ? current
              : {
                  quote: await service.quote(
                    courseId,
                    reply,
                    message,
                    approved === `${reply}:${message}`,
                    ...quoteTail(ref, regionRef),
                  ),
                  cls: reply,
                  message,
                };
          attempt = { key: crypto.randomUUID(), quote: state, sameSend: false };
        }
        pending.current = attempt;
        keyRef.current = attempt.key;
        // The Send click is the consent to this quote.
        await service.accept(attempt.quote.quote.id);
        const done = await service.send(
          courseId,
          {
            quote_id: attempt.quote.quote.id,
            idempotency_key: attempt.key,
            class: reply,
            message,
            ...(threadRef.current ? { thread_id: threadRef.current } : {}),
            ...(ref ? { lesson: ref } : {}),
            ...(ref && regionRef ? { region: regionRef } : {}),
            // Read at send time: a choice made during an earlier reply applies from this turn on.
            ...(speakerRef.current !== "guide"
              ? { speaker_key: speakerRef.current }
              : {}),
          },
          {
            onOpen: () => {
              opened = true;
              setPhase("streaming");
              setMessages((all) => [
                ...all,
                {
                  id: userId,
                  role: "user",
                  content: message,
                  status: "complete",
                },
                {
                  id: assistantId,
                  role: "assistant",
                  content: "",
                  status: "streaming",
                },
              ]);
              if (readDraft(courseId).trim() === message) setDraft("");
            },
            onThread: (id) => setThreadId(id),
            onTutor: (tutor) => update({ tutor }),
            onDelta: (delta) => {
              received += delta;
              update({ content: received });
            },
          },
          controller.signal,
        );
        setThreadId(done.thread_id);
        update({ id: done.message_id, status: "complete" });
        pending.current = null;
        setQuote(undefined);
      } catch (error) {
        // A server-side stop is the same outcome as the user's Stop: HTTP 409 `stopped` before the
        // stream opened, or an SSE `error` event with code `stopped` once a heartbeat committed the 200.
        const serverStopped =
          (error instanceof TutorApiError &&
            error.status === 409 &&
            error.code === "stopped") ||
          (error instanceof TutorStreamError && error.code === "stopped");
        const aborted =
          controller.signal.aborted ||
          serverStopped ||
          (error instanceof DOMException && error.name === "AbortError");
        if (opened) {
          const typed = error instanceof TutorStreamError ? error : undefined;
          const cut = !typed || typed.interrupted;
          // A connection cut before the first token may still have started the turn on the server:
          // look it up by key instead of handing the message back as a draft.
          const started =
            !received && cut && !aborted && attempt
              ? await service.turn(courseId, attempt.key).catch(() => null)
              : null;
          if (started) {
            update({
              status: started.message?.status ?? "interrupted",
              reason: typed?.code ?? started.end_reason,
              ...(started.message
                ? { id: started.message.id, content: started.message.content }
                : {}),
            });
          } else if (received && (aborted || cut)) {
            // The server stored the prefix: take its id, text and status as the truth.
            const stored = attempt
              ? await service.turn(courseId, attempt.key)
              : null;
            const status = aborted ? "stopped" : "interrupted";
            update({
              status: stored?.message?.status ?? status,
              reason: typed?.code ?? stored?.end_reason,
              ...(stored?.message
                ? { id: stored.message.id, content: stored.message.content }
                : {}),
            });
            if (aborted) setNotice({ kind: "stopped" });
          } else {
            setMessages((all) =>
              all.filter((m) => m.id !== assistantId && m.id !== userId),
            );
            setDraft(message);
            setNotice({ kind: aborted ? "stopped" : "failed" });
          }
          pending.current = null;
        } else if (aborted) {
          // Stopped before the first token: nothing was stored or charged and the draft is kept.
          setNotice({ kind: "stopped" });
          pending.current = null;
        } else if (contextBlock(error, `${reply}:${message}`)) {
          // Typed and free: nothing was sent to the model or charged, and the draft stays in the composer.
          setBlock(contextBlock(error, `${reply}:${message}`));
          setQuote(undefined);
          pending.current = null;
        } else if (error instanceof TutorApiError && error.status === 402) {
          setNotice({
            kind: "credits",
            nextGrantAt: error.details.next_grant_at,
          });
          pending.current = null;
        } else if (error instanceof TutorApiError && error.status === 409) {
          setQuote(undefined);
          setNotice({ kind: "stale" });
          pending.current = null;
        } else {
          // A dropped connection before the stream opened may still have started
          // the turn: its key is reused so the retry replays instead of charging.
          const network = !(error instanceof TutorApiError);
          if (network && attempt)
            pending.current = { ...attempt, sameSend: true };
          else pending.current = null;
          setNotice({ kind: "failed" });
        }
        setQuote((q) => (pending.current ? q : undefined));
      } finally {
        lock.current = false;
        abort.current = null;
        setPhase("idle");
        void refreshWallet();
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [courseId, service, current, refreshWallet, approved, ref, regionRef],
  );

  const send = () => {
    if (!text || phase !== "idle" || !online || blocked) return;
    const retry =
      pending.current?.sameSend &&
      pending.current.quote.message === text &&
      pending.current.quote.cls === cls
        ? pending.current
        : undefined;
    void deliver(text, cls, retry);
  };
  const approve = () => {
    if (blocked?.kind !== "approval") return;
    setApproved(key);
    setBlock(undefined);
    setSettled(undefined);
  };
  const askAgain = () => {
    const index = lastIndex(messages, (m) => m.status === "interrupted");
    const before = messages.slice(0, Math.max(index, 0));
    const prompt = before[lastIndex(before, (m) => m.role === "user")]?.content;
    if (!prompt || phase !== "idle" || !online) return;
    pending.current = null;
    setQuote(undefined);
    void deliver(prompt, cls);
  };
  const stop = async () => {
    const controller = abort.current;
    if (!controller) return;
    // Ask the server first so the stop is never mistaken for a disconnect, then drop the connection.
    if (keyRef.current)
      await service.stop(courseId, keyRef.current).catch(() => undefined);
    controller.abort();
  };
  const saveReply = async (messageId: string) => {
    // One request per reply at a time; the API makes a repeat idempotent as well.
    if (saving.current.has(messageId) || saves[messageId]?.state === "saved")
      return;
    saving.current.add(messageId);
    setSaves((all) => ({ ...all, [messageId]: { state: "saving" } }));
    try {
      const note = await service.saveReply(messageId, ref?.lesson_id);
      setSaves((all) => ({
        ...all,
        [messageId]: {
          state: "saved",
          pending: note.status === "enrichment_pending",
          truncated: note.truncated,
        },
      }));
    } catch {
      setSaves((all) => ({ ...all, [messageId]: { state: "error" } }));
    } finally {
      saving.current.delete(messageId);
    }
  };
  const remove = async () => {
    if (!threadId) return;
    await service.remove(threadId);
    setThreadId(undefined);
    setMessages([]);
    setSaves({});
    setNotice(undefined);
    pending.current = null;
  };
  return {
    draft,
    setDraft,
    cls,
    setCls,
    messages,
    threadId,
    wallet,
    quote: current,
    quoting,
    block: blocked,
    approve,
    phase,
    notice,
    loading,
    online,
    send,
    askAgain,
    stop,
    remove,
    saves,
    saveReply,
    roster,
    speaker,
    setSpeaker,
    reloadPersonas: (silent = false) => {
      if (service.personas && !silent) setRoster({ state: "loading" });
      setPersonaTry((n) => n + 1);
    },
    reload: () => {
      setNotice(undefined);
      setAttempt((n) => n + 1);
    },
  };
}
