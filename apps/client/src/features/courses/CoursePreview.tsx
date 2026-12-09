import { LessonEstimateChip } from "./LessonEstimateChip";
import { lengthFromBrief } from "./lessonLength";
import { useEffect, useRef, useState } from "react";
import { Button } from "../design/Button";
import { session } from "../accounts/session";
import { quoteAPI, type ActionQuote } from "../pricing/quotes";
import { sendCommand } from "../lesson-player/bridge";
import { briefFields, type BriefRevision } from "./brief";
import { useUiPreferences } from "../design/localization/Preferences";
import { CourseCreate } from "./CourseCreate";
import type { ClarifyingQuestion, ConfirmedOutline } from "./outline";
import { CourseOutline } from "./CourseOutline";
import {
  outlineApi,
  readWorkingOutline,
  sampleOutline,
  type OutlineDraft,
} from "./outline";
import type { Outline } from "../design/chat/OutlineEditor";
import { AppLink } from "../../lib/navigation";
import { SandboxFrame } from "../lesson-player/SandboxFrame";
import { trackQuoteShown } from "../../lib/analytics";

type PreviewQuote = Pick<
  ActionQuote,
  "id" | "content_ceiling" | "pricing_version" | "expires_at"
>;
export type Preview = {
  sample_outline: {
    title: string;
    units: { title: string; lessons: { title: string; goal: string }[] }[];
  };
  example_slides: {
    slide_id: string;
    html: string;
    narration: string;
    duration_ms: number;
  }[];
  // 0 to 3 questions; absent when the brief settles the outline (LQ-4).
  clarifying_questions?: ClarifyingQuestion[];
};
interface PreviewService {
  wallet?(): Promise<{
    check_in?: number;
    purchased: number;
    subscription: number;
    unverified?: boolean;
  }>;
  quote(revision: string): Promise<PreviewQuote>;
  accept(id: string): Promise<unknown>;
  preview(revision: string, quoteId: string): Promise<Preview>;
}
const previewApi: PreviewService = {
  wallet: () => session.request("/v1/me/credits"),
  quote: (revision) => quoteAPI.create("preview", undefined, revision),
  accept: quoteAPI.accept,
  preview: (revision, quoteId) =>
    session.request(
      "/v1/courses/preview",
      "POST",
      {
        brief_revision: revision,
      },
      { "X-Quote-ID": quoteId },
    ),
};
// A deploy or restart in the middle of a preview surfaces as a network error, 502 or 503. The server has then
// released the reservation, so retrying the same quote is refused; one automatic retry takes a fresh quote
// and goes ahead only when it costs no more than the quote the learner accepted.
function isTransient(e: unknown) {
  const status = (e as { status?: number } | undefined)?.status;
  return e instanceof TypeError || status === 502 || status === 503;
}
const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'">`;
export function CoursePreview({
  revision,
  service = previewApi,
  onBack,
  onStep,
  demoEpoch = 0,
}: {
  revision: BriefRevision;
  service?: PreviewService;
  onBack: () => void;
  onStep?: (step: number) => void;
  demoEpoch?: number;
}) {
  const { reducedMotion, number, t } = useUiPreferences();
  const [quoted, setQuoted] = useState<{
    revision: string;
    quote: PreviewQuote;
  }>();
  const [preview, setPreview] = useState<Preview>();
  const [outline, setOutline] = useState(false);
  const [savedOutline, setSavedOutline] = useState<OutlineDraft | null>(null);
  const [workingOutline, setWorkingOutline] = useState(() =>
    readWorkingOutline(revision.id),
  );
  const [creation, setCreation] = useState<ConfirmedOutline>();
  const [editor, setEditor] = useState<{
    value: Outline;
    draft?: OutlineDraft;
  }>();
  useEffect(() => {
    let active = true;
    void outlineApi
      .latest(revision.id)
      .then((draft) => {
        if (!active || !draft) return;
        setSavedOutline(draft);
        const owner = session.current()?.id ?? "";
        let step = "";
        try {
          step = sessionStorage.getItem(`course-creation-step:${owner}`) ?? "";
        } catch {
          /* ignore */
        }
        if (step === "4" && draft.confirmed) {
          setCreation(draft.confirmed);
          onStep?.(4);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [revision.id, onStep]);
  function editOutline() {
    if (!editor)
      setEditor(
        workingOutline
          ? { value: workingOutline.value, draft: workingOutline.draft }
          : savedOutline
            ? { value: savedOutline.outline, draft: savedOutline }
            : { value: sampleOutline(preview?.sample_outline.units ?? []) },
      );
    setOutline(true);
    onStep?.(3);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [index, setIndex] = useState(0);
  const [paidBalance, setPaidBalance] = useState<number>();
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(Date.now);
  const operation = useRef(0);
  const [previousDemoEpoch, setPreviousDemoEpoch] = useState(demoEpoch);
  if (previousDemoEpoch !== demoEpoch) {
    setPreviousDemoEpoch(demoEpoch);
    setQuoted(undefined);
    setPreview(undefined);
    setBusy(false);
    setError("");
  }
  useEffect(() => {
    operation.current++;
  }, [demoEpoch]);
  const frame = useRef<HTMLIFrameElement>(null);
  const quote = quoted?.revision === revision.id ? quoted.quote : undefined;
  useEffect(() => {
    if (quote && !preview && !outline && !creation)
      trackQuoteShown({
        quote_id: quote.id,
        feature: "preview",
        pricing_version: quote.pricing_version,
      });
  }, [quote, preview, outline, creation]);
  const expired = !!quote && Date.parse(quote.expires_at) <= now;
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    sendCommand(frame.current?.contentWindow ?? null, {
      type: "set_motion",
      reduced: reducedMotion,
    });
  }, [reducedMotion]);
  useEffect(
    () => () => {
      operation.current++;
    },
    [revision.id],
  );
  function back() {
    operation.current++;
    setQuoted(undefined);
    setPreview(undefined);
    setBusy(false);
    setError("");
    setOutline(false);
    onStep?.(1);
    onBack();
  }
  async function review() {
    const current = ++operation.current;
    setBusy(true);
    setError("");
    setQuoted(undefined);
    setPreview(undefined);
    setOutline(false);
    onStep?.(2);
    try {
      const [next, wallet] = await Promise.all([
        service.quote(revision.id),
        service.wallet?.().catch(() => undefined),
      ]);
      if (current === operation.current)
        setPaidBalance(
          wallet && !wallet.unverified
            ? (wallet.check_in ?? 0) + wallet.purchased + wallet.subscription
            : undefined,
        );
      if (current === operation.current)
        setQuoted({ revision: revision.id, quote: next });
    } catch {
      if (current === operation.current)
        setError("Quote unavailable. Your brief is kept; connect and retry.");
    } finally {
      if (current === operation.current) setBusy(false);
    }
  }
  async function generate() {
    if (
      !quote ||
      expired ||
      busy ||
      (paidBalance !== undefined && paidBalance < quote.content_ceiling)
    )
      return;
    const current = ++operation.current;
    setBusy(true);
    setError("");
    try {
      let result: Preview;
      try {
        await service.accept(quote.id);
        if (current !== operation.current) return;
        result = await service.preview(revision.id, quote.id);
      } catch (first) {
        if (!isTransient(first)) throw first;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        if (current !== operation.current) return;
        const fresh = await service.quote(revision.id);
        if (fresh.content_ceiling > quote.content_ceiling) throw first;
        await service.accept(fresh.id);
        if (current !== operation.current) return;
        result = await service.preview(revision.id, fresh.id);
      }
      if (current !== operation.current) return;
      if (
        !result.sample_outline?.units?.length ||
        !result.example_slides?.length
      )
        throw new Error("Invalid preview. Your brief is kept.");
      setPreview(result);
      setIndex(0);
      setPlaying(false);
      setQuoted(undefined);
    } catch (e) {
      if (current === operation.current) {
        setQuoted(undefined);
        setError(
          e instanceof Error
            ? e.message
            : "Preview unavailable. Your brief is kept; retry with a fresh quote.",
        );
      }
    } finally {
      if (current === operation.current) setBusy(false);
    }
  }
  const slide = preview?.example_slides[index];
  if (creation)
    return (
      <CourseCreate
        key={`${creation.draft_id}:${creation.revision}`}
        snapshot={creation}
        onBack={() => {
          setCreation(undefined);
          onStep?.(3);
        }}
      />
    );
  return (
    <section className="course-preview" aria-label={t("preview.personalized")}>
      {editor && (
        <div hidden={!outline} className="outline-surface">
          <CourseOutline
            briefRevision={revision.id}
            visible={outline}
            lessonLength={lengthFromBrief(revision.brief.lesson_length)}
            questions={preview?.clarifying_questions ?? []}
            initialValue={editor.value}
            initialDraft={editor.draft}
            onConfirmed={(snapshot) => {
              setCreation(snapshot);
              onStep?.(4);
            }}
            onSaved={(draft) => {
              setSavedOutline(draft);
              setWorkingOutline(undefined);
            }}
            onBack={() => {
              setOutline(false);
              onStep?.(2);
            }}
          />
        </div>
      )}
      <div hidden={outline}>
        {(savedOutline || workingOutline) && !preview && (
          <Button onClick={editOutline}>
            {t(
              workingOutline
                ? "outline.resume_unsaved"
                : "outline.resume_saved",
            )}
          </Button>
        )}
        {busy && <p role="status">Preparing preview… Your brief is kept.</p>}
        {error && <p role="alert">{error}</p>}
        {preview ? (
          <>
            <span className="sample-badge">{t("preview.sample_badge")}</span>
            <h2>{t("preview.course_title")}</h2>
            <p>{t("preview.sample_description")}</p>
            <>
              {slide && (
                <>
                  <SandboxFrame
                    ref={frame}
                    title={t("preview.sample_frame", { index: index + 1 })}
                    html={csp + slide.html}
                    onLoad={() => {
                      sendCommand(frame.current?.contentWindow ?? null, {
                        type: "pause",
                      });
                      sendCommand(frame.current?.contentWindow ?? null, {
                        type: "set_motion",
                        reduced: reducedMotion,
                      });
                    }}
                  />
                  <p>{slide.narration}</p>
                  <p>
                    {t("preview.sample_progress", {
                      index: index + 1,
                      count: preview.example_slides.length,
                    })}{" "}
                    {t("preview.sample_playback")}
                  </p>
                  <Button
                    onClick={() => {
                      sendCommand(frame.current?.contentWindow ?? null, {
                        type: playing ? "pause" : "play",
                      });
                      setPlaying(!playing);
                    }}
                  >
                    {t(
                      playing ? "preview.sample_pause" : "preview.sample_play",
                    )}
                  </Button>
                  <Button
                    variant="quiet"
                    disabled={index === 0}
                    onClick={() => {
                      setIndex(index - 1);
                      setPlaying(false);
                    }}
                  >
                    {t("preview.sample_previous")}
                  </Button>
                  <Button
                    variant="quiet"
                    disabled={index === preview.example_slides.length - 1}
                    onClick={() => {
                      setIndex(index + 1);
                      setPlaying(false);
                    }}
                  >
                    {t("preview.sample_next")}
                  </Button>
                </>
              )}
              <Button
                onClick={() => {
                  editOutline();
                }}
              >
                {t("outline.sample_review")}
              </Button>
              <Button variant="quiet" onClick={() => void review()}>
                {t("preview.regenerate_cost")}
              </Button>
            </>
            <Button variant="quiet" onClick={back}>
              {t("preview.discard")}
            </Button>
          </>
        ) : (
          <>
            {quote && (
              <div aria-live="polite">
                <h2>Ready to preview?</h2>
                <h3>{revision.brief.topic}</h3>
                <dl>
                  {briefFields
                    .filter((field) => revision.brief[field.id])
                    .map((field) => (
                      <div key={field.id}>
                        <dt>{field.label}</dt>
                        <dd>{revision.brief[field.id]}</dd>
                      </div>
                    ))}
                </dl>
                <LessonEstimateChip
                  lessonLength={lengthFromBrief(revision.brief.lesson_length)}
                  surface="preview"
                />
                <p>
                  Up to {number(quote.content_ceiling)} credits · Original terms{" "}
                  {quote.pricing_version}
                </p>
                <p>
                  Purchased credits required. Daily free credits cannot pay for
                  previews.
                </p>
                {paidBalance !== undefined && (
                  <p>
                    Eligible balance {number(paidBalance)} →{" "}
                    {number(Math.max(0, paidBalance - quote.content_ceiling))}{" "}
                    credits
                  </p>
                )}
                {paidBalance !== undefined &&
                  paidBalance < quote.content_ceiling && (
                    <p role="alert">
                      Not enough eligible credits. Your brief is kept.
                    </p>
                  )}
                <p>
                  Your confirmed brief stays saved. This preview creates no
                  course or enrollment.
                </p>
                <p>Expires {new Date(quote.expires_at).toLocaleString()}</p>
                {expired ? (
                  <p role="alert">
                    Quote expired. Review a fresh quote before continuing.
                  </p>
                ) : (
                  <Button
                    disabled={
                      busy ||
                      (paidBalance !== undefined &&
                        paidBalance < quote.content_ceiling)
                    }
                    onClick={() => void generate()}
                  >
                    Confirm &amp; preview · {number(quote.content_ceiling)}
                  </Button>
                )}
              </div>
            )}
            <Button disabled={busy} onClick={() => void review()}>
              {quote ? "Renew preview quote" : "Review preview cost"}
            </Button>
            {(quote || error) && (
              <AppLink href="/credits">
                Get credits — your brief is kept
              </AppLink>
            )}
            <Button variant="quiet" onClick={back}>
              Back to brief
            </Button>
          </>
        )}
      </div>
    </section>
  );
}
