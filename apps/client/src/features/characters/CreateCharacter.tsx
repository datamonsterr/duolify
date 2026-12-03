import { useCallback, useEffect, useRef, useState } from "react";
import { AuthError } from "../accounts/session";
import { Button } from "../design/Button";
import { Feedback } from "../design/chat/Feedback";
import {
  characterCreation,
  characterJobRecoveryKey,
  type CreateJob,
} from "./creation";
import type { CharacterRecord } from "./library";
import {
  characterRequestFailureMessageKey,
  draftFailureMessageKey,
  type CharactersV2Id,
} from "./messages";
import { useCharacterT } from "./useCharacterT";
import { AppLink } from "../../lib/navigation";
import { trackQuoteShown } from "../../lib/analytics";

const terminal = (j: CreateJob) =>
  ["succeeded", "failed", "rejected", "cancelled"].includes(j.state);
const draftHandoff = (job: CreateJob) =>
  job.state === "failed" || (job.state === "succeeded" && !!job.draft);
const requestFailure = (error: unknown): CharactersV2Id => {
  if (
    error instanceof TypeError ||
    (typeof navigator !== "undefined" && !navigator.onLine)
  ) {
    return "characters.request_failed.connection";
  }
  return error instanceof AuthError
    ? characterRequestFailureMessageKey(error.message)
    : "characters.request_failed.connection";
};
export function CreateCharacter({
  record,
  initialPrompt = "",
  onCreated,
  onDraft,
}: {
  record?: CharacterRecord;
  initialPrompt?: string;
  onCreated: (record: CharacterRecord) => void;
  onDraft?: (job: CreateJob, prompt?: string) => void;
}) {
  const t = useCharacterT();
  const [available, setAvailable] = useState<boolean | null>(null);
  const [prompt, setPrompt] = useState(initialPrompt);
  const [job, setJob] = useState<CreateJob | null>(null);
  useEffect(() => {
    if (job?.quote && !terminal(job))
      trackQuoteShown({
        quote_id: job.quote.id,
        feature: "character_create",
        pricing_version: job.quote.pricing_version,
      });
  }, [job]);
  const [error, setError] = useState<CharactersV2Id | null>(null);
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const receive = useCallback((j: CreateJob) => {
    if (terminal(j)) setPrompt("");
    setJob(j);
  }, []);
  const key = useRef(crypto.randomUUID());
  const notified = useRef("");
  const submittedPrompt = useRef<string>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const promptField = useRef<HTMLTextAreaElement>(null);
  const pendingPromptFocus = useRef(Boolean(initialPrompt));
  // Recovery contains an opaque job ID only. The source description stays in
  // memory while reviewing a proposed draft. Every API read checks ownership.
  const recoveryKey = characterJobRecoveryKey();
  const created = useRef(onCreated);
  const drafted = useRef(onDraft);
  useEffect(() => {
    created.current = onCreated;
    drafted.current = onDraft;
  }, [onCreated, onDraft]);
  useEffect(() => {
    let active = true;
    characterCreation
      .availability()
      .then((a) => {
        if (active) setAvailable(a.enabled);
      })
      .catch((e) => {
        if (active) {
          setAvailable(false);
          setError(requestFailure(e));
        }
      });
    const saved = sessionStorage.getItem(recoveryKey);
    if (saved)
      characterCreation
        .get(saved)
        .then((j) => {
          if (active) receive(j);
        })
        .catch((e) => {
          if (!active) return;
          if (e instanceof AuthError && e.status === 404)
            sessionStorage.removeItem(recoveryKey);
          setError(requestFailure(e));
        });
    return () => {
      active = false;
    };
  }, [recoveryKey, receive, retry]);
  useEffect(() => {
    if (!job) return;
    sessionStorage.setItem(recoveryKey, job.id);
    if (terminal(job)) {
      const handoff = draftHandoff(job) && drafted.current;
      if (!handoff) sessionStorage.removeItem(recoveryKey);
      if (notified.current === job.id) return;
      notified.current = job.id;
      const description = submittedPrompt.current;
      submittedPrompt.current = undefined;
      if (job.character) created.current(job.character);
      else if (handoff) handoff(job, description);
      return;
    }
    if (!["queued", "running", "screening"].includes(job.state)) return;
    let active = true;
    const timer = setTimeout(() => {
      characterCreation
        .get(job.id)
        .then((j) => {
          if (active) {
            receive(j);
            setError(null);
          }
        })
        .catch((e) => {
          if (active) setError(requestFailure(e));
        });
    }, 600);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [job, recoveryKey, retry, receive]);
  async function review() {
    if (pending || !available) return;
    setPending(true);
    setError(null);
    try {
      const quoted = await characterCreation.quote({
        request_key: key.current,
        prompt,
        ...(onDraft ? { draft_schema_version: 2 as const } : {}),
        ...(record
          ? { character_id: record.id, expected_version: record.version }
          : {}),
      });
      submittedPrompt.current = prompt;
      receive(quoted);
    } catch (e) {
      setError(requestFailure(e));
    } finally {
      setPending(false);
    }
  }
  async function confirm() {
    if (!job?.quote || pending) return;
    setPending(true);
    setError(null);
    try {
      receive(await characterCreation.confirm(job.id, job.quote.id));
    } catch (e) {
      setError(requestFailure(e));
    } finally {
      setPending(false);
    }
  }
  const busy =
    pending ||
    (!!job && ["screening", "queued", "running"].includes(job.state));
  useEffect(() => {
    if (!pendingPromptFocus.current) return;
    if (available === true && !busy && (!job || !terminal(job))) {
      pendingPromptFocus.current = false;
      promptField.current?.focus();
    } else if (available === false) {
      pendingPromptFocus.current = false;
      heading.current?.focus();
    }
  }, [available, busy, job]);
  const terminalFailure =
    job &&
    terminal(job) &&
    job.state !== "succeeded" &&
    !(onDraft && draftHandoff(job));
  const failureKey =
    error ??
    (terminalFailure
      ? draftFailureMessageKey(
          job.state === "cancelled" ? "cancelled" : job.reason_code,
        )
      : null);
  const needsCredits =
    failureKey === "characters.request_failed.insufficient_credits";
  return (
    <section
      className="character-create character-card"
      aria-busy={busy && !error}
    >
      <h2 ref={heading} tabIndex={-1}>
        {record ? "Regenerate private character" : "Create a private character"}
      </h2>
      <p>
        AI maps your description to the original rig, then screens it. Your
        description stays private. Manual edits and built-in characters are
        free.
      </p>
      {available === null && <p>Checking creation availability…</p>}
      {available === false && !error && (
        <p>
          Creation is unavailable until pricing is approved. Built-ins and free
          edits remain available.
        </p>
      )}
      {failureKey && (
        <Feedback
          tone="danger"
          blocking
          title={t(
            error
              ? "characters.request_failed.title"
              : "characters.draft_failed.title",
          )}
          action={
            error === "characters.request_failed.connection"
              ? t("characters.request_failed.retry_connection")
              : undefined
          }
          onAction={() => {
            setError(null);
            setRetry((n) => n + 1);
          }}
        >
          <p>{t(failureKey)}</p>
          {(terminalFailure || needsCredits) && (record || job?.target) && (
            <p>{t("characters.draft_failed.previous_unchanged")}</p>
          )}
          {needsCredits && (
            <AppLink className="duo-button quiet" href="/credits">
              {t("characters.request_failed.credits_link")}
            </AppLink>
          )}
        </Feedback>
      )}
      {(!job || terminal(job)) && (
        <>
          {job?.state === "succeeded" && (
            <p role="status">
              Character ready. Previous lessons keep their saved version.
            </p>
          )}
          {(!job || !terminal(job)) && (
            <label>
              Describe your original character
              <textarea
                ref={promptField}
                aria-label="Describe your original character"
                value={prompt}
                maxLength={3000}
                onChange={(e) => {
                  setPrompt(e.target.value);
                  key.current = crypto.randomUUID();
                }}
                disabled={busy || available !== true}
              />
              <small>1–1,500 characters. Original characters only.</small>
            </label>
          )}
          {job && terminal(job) ? (
            <Button
              variant="secondary"
              onClick={() => {
                key.current = crypto.randomUUID();
                setJob(null);
                setError(null);
                heading.current?.focus();
              }}
            >
              New character request
            </Button>
          ) : (
            <Button
              disabled={available !== true || busy || !prompt.trim()}
              onClick={() => void review()}
            >
              Review character quote
            </Button>
          )}
        </>
      )}
      {job?.quote && !terminal(job) && (
        <div className="character-quote">
          {job.proposal && <strong>UNAPPROVED development proposal</strong>}
          <p>Pricing version: {job.quote.pricing_version}</p>
          <p>
            Maximum {job.quote.content_ceiling} Credits ·{" "}
            {record ? "Regeneration" : "Creation"}
          </p>
          {job.quote.expires_at && (
            <p>
              Quote expires: {new Date(job.quote.expires_at).toLocaleString()}
            </p>
          )}
          <p>
            Confirm to reserve Credits. A failed or cancelled result releases
            the reservation. Your existing version stays usable.
          </p>
          {job.state === "quoted" && (
            <Button disabled={busy} onClick={() => void confirm()}>
              Confirm character credits
            </Button>
          )}
        </div>
      )}
      {job && !terminal(job) && (
        <>
          {busy && (
            <p role="status">
              Creating and screening… You can reconnect to this job. The job has
              a bounded deadline.
            </p>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              setError(null);
              void characterCreation
                .cancel(job.id)
                .then(receive)
                .catch((e) => setError(requestFailure(e)));
            }}
          >
            Cancel character request
          </Button>
        </>
      )}
      <AppLink className="shell-link" href="/courses">
        Use Default cast
      </AppLink>
    </section>
  );
}
