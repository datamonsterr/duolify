import {
  lazy,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { ActionBar, Cluster } from "../design/layout";
import { ActionFooter } from "../design/sheet/ActionFooter";
import { Button } from "../design/Button";
import { Feedback } from "../design/chat/Feedback";
import { useCharacterT } from "./useCharacterT";
import {
  characterErrorMessageKey,
  draftFailureMessageKey,
  type CharactersV2Id,
} from "./messages";
import { characterLibrary, type CharacterRecord } from "./library";
import type { CharacterSpec, Accessory, Expression } from "./types";
import { compileRigSvg } from "./rig";
import { validateCharacterSpec } from "./schema";
import "./characters.css";
import { CreateCharacter } from "./CreateCharacter";
import { forgetCharacterJob } from "./creation";
import { CharacterCreator } from "./CharacterCreator";
import { CastAvatar } from "./CastAvatar";
import { CharacterPreview as CharacterPreviewV2 } from "./CharacterPreview";
import type { CharacterSpecV2 } from "./types-v2";
import { AppLink } from "../../lib/navigation";
import { guidedEnabled } from "../guided-chat/flags";

const GuidedCharacterCreate = lazy(() =>
  import("./GuidedCharacterCreate").then((m) => ({
    default: m.GuidedCharacterCreate,
  })),
);

const failure = characterErrorMessageKey;
const fieldIssues = {
  name: [["invalid_name_length", "characters.library.name_length"]],
  bio: [["invalid_bio_length", "characters.library.bio_length"]],
  backstory: [
    ["invalid_backstory_length", "characters.library.backstory_length"],
  ],
  traits: [
    ["invalid_traits_count", "characters.library.traits_count"],
    ["invalid_trait_length", "characters.library.trait_length"],
    ["duplicate_trait", "characters.library.trait_distinct"],
  ],
  speaking_style: [
    ["invalid_speaking_style_length", "characters.library.speaking_length"],
  ],
  persona_prompt: [
    ["invalid_persona_prompt_length", "characters.library.persona_length"],
  ],
  colors: [
    ["invalid_palette_hex", "characters.library.color_format"],
    ["invalid_contrast", "characters.library.color_contrast"],
  ],
  accessories: [
    ["too_many_accessories", "characters.library.accessories_count"],
  ],
} as const;

export function CharacterPreview({
  spec,
  document,
}: {
  spec: CharacterSpec;
  document?: CharacterSpecV2;
}) {
  const [expression, setExpression] = useState<Expression>("idle");
  if (document) return <CharacterPreviewV2 spec={document} />;
  const svg = compileRigSvg(spec, expression);
  return (
    <div className="character-preview">
      <iframe
        title="Character preview"
        sandbox=""
        srcDoc={`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;display:grid;place-items:center}svg{width:160px;height:160px}</style>${svg}`}
      />
      <label>
        Expression
        <select
          value={expression}
          onChange={(e) => setExpression(e.target.value as Expression)}
        >
          {spec.expressions.map((value) => (
            <option key={value}>{value}</option>
          ))}
        </select>
      </label>
      <small>Provisional original rig · static preview</small>
    </div>
  );
}

export function CharacterLibrary() {
  const [records, setRecords] = useState<CharacterRecord[] | null>(null);
  const [regenerating, setRegenerating] = useState<
    CharacterRecord | undefined
  >();
  const [retryPrompt, setRetryPrompt] = useState<string>();
  const [selected, setSelected] = useState<CharacterRecord | null>(null);
  const [creator, setCreator] = useState<{
    record?: CharacterRecord;
    draft?: CharacterSpecV2;
    draftFailureKey?: CharactersV2Id;
    draftPrompt?: string;
    promptJob?: string;
  } | null>(null);
  const t = useCharacterT();
  const [chat, setChat] = useState(false);
  const [draft, setDraft] = useState<CharacterSpec | null>(null);
  const [deleting, setDeleting] = useState<CharacterRecord | null>(null);
  const [listError, setListError] = useState(false);
  const [issues, setIssues] = useState<string[]>([]);
  const editFeedback = useRef<HTMLDivElement>(null);
  const editId = useId();
  const [error, setError] = useState<CharactersV2Id | null>(null);
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState(false);
  const [reload, setReload] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    let active = true;
    characterLibrary
      .list()
      .then((value) => {
        if (active) {
          setRecords(value);
          setListError(false);
        }
      })
      .catch(() => {
        if (active) setListError(true);
      });
    return () => {
      active = false;
    };
  }, [reload]);
  useEffect(() => {
    if (selected && (error || issues.length)) editFeedback.current?.focus();
  }, [selected, error, issues]);
  function fieldError(field: keyof typeof fieldIssues) {
    const messages = fieldIssues[field]
      .filter(([code]) => issues.includes(code))
      .map(([, message]) => t(message));
    const id = messages.length ? `${editId}-${field}` : undefined;
    return {
      attributes: {
        "aria-invalid": id ? true : undefined,
        "aria-describedby": id,
      },
      message: id && (
        <span id={id} className="field-error">
          {messages.join(" ")}
        </span>
      ),
    };
  }
  function close() {
    setSelected(null);
    setDraft(null);
    setIssues([]);
    setError(null);
    setTimeout(() => title.current?.focus(), 0);
  }
  async function save() {
    if (!draft || !selected || pending) return;
    const validation = validateCharacterSpec(draft);
    setError(null);
    setIssues(validation.errors ?? []);
    if (!validation.valid) return;
    setPending(true);
    try {
      const updated = await characterLibrary.edit(selected, draft);
      setRecords((current) =>
        current!.map((record) => (record.id === updated.id ? updated : record)),
      );
      close();
      setNotice("Saved a new version. Previous lessons stay unchanged.");
    } catch (err) {
      setError(failure(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="characters-page" aria-busy={pending}>
      {!creator && (
        <>
          <AppLink className="shell-link" href="/settings">
            Back to Settings
          </AppLink>
          <h1 ref={title} tabIndex={-1}>
            Private characters
          </h1>
        </>
      )}
      {!creator && (
        <>
          <p>
            Your private library. Manual edits are free. New versions apply to
            future lessons and chat.
          </p>
          <p>
            Original fixture art is provisional. Live AI creation remains gated.
          </p>
        </>
      )}
      {creator && (
        <CharacterCreator
          key={creator.record?.id ?? "new"}
          record={creator.record}
          draft={creator.draft}
          draftFailure={
            creator.draftFailureKey && (
              <>
                <p>{t(creator.draftFailureKey)}</p>
                {creator.record && (
                  <p>{t("characters.draft_failed.previous_unchanged")}</p>
                )}
              </>
            )
          }
          draftPrompt={creator.draftPrompt}
          onClose={() => {
            if (creator.promptJob) forgetCharacterJob(creator.promptJob);
            if (creator.draftFailureKey) {
              setRegenerating(creator.record);
              setRetryPrompt(creator.draftPrompt);
            }
            setCreator(null);
            setError(null);
          }}
          onSaved={(record) => {
            setRecords((current) => [
              ...(current ?? []).filter((r) => r.id !== record.id),
              record,
            ]);
            if (creator.promptJob) forgetCharacterJob(creator.promptJob);
            if (!creator.record || creator.promptJob) setCreator(null);
            setError(null);
          }}
        />
      )}
      {chat && (
        <Suspense fallback={<p role="status">…</p>}>
          <GuidedCharacterCreate
            onClose={() => setChat(false)}
            onFullEditor={() => {
              setChat(false);
              setCreator({});
            }}
            onSaved={(record) =>
              setRecords((current) => [
                ...(current ?? []).filter((r) => r.id !== record.id),
                record,
              ])
            }
          />
        </Suspense>
      )}
      {!selected && !creator && !chat && (
        <CharacterEntry
          chat={
            guidedEnabled("character_create") ? (
              <Button onClick={() => setChat(true)}>
                {t("characters.v2.chat")}
              </Button>
            ) : null
          }
          create={
            <Button
              key="new"
              variant="secondary"
              onClick={() => setCreator({})}
            >
              {t("characters.v2.new")}
            </Button>
          }
        />
      )}
      {!selected && !creator && (
        <CreateCharacter
          key={regenerating?.id ?? "new"}
          record={regenerating}
          initialPrompt={retryPrompt}
          onDraft={(job, prompt) => {
            const target = job.target ?? regenerating;
            const existing = target?.document;
            const draft = job.draft;
            setCreator({
              record: target,
              draft:
                existing && draft
                  ? {
                      ...draft,
                      info: existing.info,
                      identity: existing.identity,
                      personality: existing.personality,
                      voice_key: existing.voice_key,
                    }
                  : draft,
              draftPrompt: prompt,
              promptJob: job.id,
              draftFailureKey:
                job.state === "failed"
                  ? draftFailureMessageKey(job.reason_code)
                  : undefined,
            });
            setRetryPrompt(undefined);
            setRegenerating(undefined);
          }}
          onCreated={(record) => {
            setRecords((current) => [
              ...(current ?? []).filter((r) => r.id !== record.id),
              record,
            ]);
            setRetryPrompt(undefined);
            setRegenerating(undefined);
          }}
        />
      )}
      {notice && <p role="status">{notice}</p>}
      {!selected &&
        !creator &&
        (listError ? (
          <Feedback
            tone="danger"
            blocking
            title={t("characters.library.load_failed")}
            action={t("characters.library.retry")}
            onAction={() => {
              setListError(false);
              setReload((n) => n + 1);
            }}
          >
            <p>{t("characters.request_failed.connection")}</p>
          </Feedback>
        ) : records === null ? (
          <p role="status">Loading characters…</p>
        ) : null)}
      {!selected && !creator && !listError && records && (
        <div className="character-list">
          {records.length === 0 && <p>No private characters yet.</p>}
          {records.map((record) => (
            <article className="character-card" key={record.id}>
              <h2>{record.spec.info.name}</h2>
              <p>{record.spec.info.bio}</p>
              <small>Version {record.version} · Private</small>
              <CastAvatar
                spec={record.spec}
                document={record.document}
                size={96}
              />
              <ActionBar
                primary={
                  <Button
                    aria-label={`${t("characters.library.edit")} ${record.spec.info.name}`}
                    onClick={() => {
                      setSelected(record);
                      setDraft(structuredClone(record.spec));
                      setNotice("");
                      setError(null);
                    }}
                  >
                    {t("characters.library.edit")}
                  </Button>
                }
                secondary={[
                  ...(record.document && !record.read_only
                    ? [
                        <Button
                          key="customize"
                          variant="secondary"
                          aria-label={`${t("characters.v2.customize")} ${record.spec.info.name}`}
                          onClick={() => {
                            setCreator({ record });
                            window.scrollTo({ top: 0, behavior: "instant" });
                          }}
                        >
                          {t("characters.v2.customize")}
                        </Button>,
                      ]
                    : []),
                  <Button
                    key="regenerate"
                    variant="secondary"
                    aria-label={`${t("characters.library.regenerate")} ${record.spec.info.name}`}
                    onClick={() => {
                      setRetryPrompt(undefined);
                      setRegenerating(record);
                      window.scrollTo({ top: 0, behavior: "instant" });
                    }}
                  >
                    {t("characters.library.regenerate")}
                  </Button>,
                  <Button
                    key="delete"
                    variant="quiet"
                    aria-label={`${t("characters.library.delete")} ${record.spec.info.name}`}
                    onClick={() => {
                      setError(null);
                      setDeleting(record);
                    }}
                  >
                    {t("characters.library.delete")}
                  </Button>,
                ]}
              />
            </article>
          ))}
        </div>
      )}
      {selected && draft && (
        <form
          className="character-editor"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <h2>Edit {selected.spec.info.name}</h2>
          <CharacterPreview spec={draft} />
          <fieldset disabled={pending}>
            <legend>Info and personality</legend>
            {(
              [
                ["name", "Name", 40],
                ["bio", "Bio", 280],
                ["backstory", "Backstory", 800],
              ] as const
            ).map(([key, label, max]) => (
              <label key={key}>
                {label}
                <textarea
                  aria-label={label}
                  {...fieldError(key).attributes}
                  autoFocus={key === "name"}
                  value={draft.info[key]}
                  maxLength={max * 2}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      info: { ...draft.info, [key]: e.target.value },
                    })
                  }
                />
                {fieldError(key).message}
              </label>
            ))}
            <label>
              Traits
              <input
                aria-label="Traits"
                {...fieldError("traits").attributes}
                value={draft.personality.traits.join(", ")}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    personality: {
                      ...draft.personality,
                      traits: e.target.value
                        .split(",")
                        .map((value) => value.trim()),
                    },
                  })
                }
              />
              <small>
                1–5 unique traits, separated by commas; 40 characters each.
              </small>
              {fieldError("traits").message}
            </label>
            {(
              [
                ["speaking_style", "Speaking style", 200],
                ["persona_prompt", "Persona prompt", 500],
              ] as const
            ).map(([key, label, max]) => (
              <label key={key}>
                {label}
                <textarea
                  aria-label={label}
                  {...fieldError(key).attributes}
                  maxLength={max * 2}
                  value={draft.personality[key]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      personality: {
                        ...draft.personality,
                        [key]: e.target.value,
                      },
                    })
                  }
                />
                {fieldError(key).message}
              </label>
            ))}
          </fieldset>
          <fieldset disabled={pending}>
            <legend>Original appearance and voice</legend>
            {(
              [
                ["body_shape", "Body shape", ["round", "bean", "star"]],
                ["eyes", "Eyes", ["round", "oval", "sleepy"]],
                ["mouth", "Mouth", ["smile", "line", "open"]],
              ] as const
            ).map(([key, label, options]) => (
              <label key={key}>
                {label}
                <select
                  value={draft.appearance[key]}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      appearance: {
                        ...draft.appearance,
                        [key]: e.target.value,
                      },
                    })
                  }
                >
                  {options.map((value) => (
                    <option key={value}>{value}</option>
                  ))}
                </select>
              </label>
            ))}
            {(["body", "accent", "outline"] as const).map((key) => (
              <label key={key}>
                {key[0].toUpperCase() + key.slice(1)} color
                <input
                  value={draft.appearance.palette[key]}
                  {...fieldError("colors").attributes}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      appearance: {
                        ...draft.appearance,
                        palette: {
                          ...draft.appearance.palette,
                          [key]: e.target.value,
                        },
                      },
                    })
                  }
                />
              </label>
            ))}
            {fieldError("colors").message}
            <div
              className="character-accessories"
              role="group"
              aria-label="Accessories"
              aria-describedby={
                fieldError("accessories").attributes["aria-describedby"]
              }
            >
              {(["glasses", "scarf", "hat", "badge"] as Accessory[]).map(
                (value) => (
                  <label key={value}>
                    <input
                      type="checkbox"
                      checked={draft.appearance.accessories.includes(value)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          appearance: {
                            ...draft.appearance,
                            accessories: e.target.checked
                              ? [...draft.appearance.accessories, value]
                              : draft.appearance.accessories.filter(
                                  (a) => a !== value,
                                ),
                          },
                        })
                      }
                    />
                    {value}
                  </label>
                ),
              )}
            </div>
            {fieldError("accessories").message}
            <small>
              Choose up to two accessories. Body and outline need readable
              contrast.
            </small>
            <label>
              Voice
              <select
                value={draft.voice_key}
                onChange={(e) =>
                  setDraft({ ...draft, voice_key: e.target.value })
                }
              >
                {["guide", "supporter", "companion"].map((key) => (
                  <option key={key} value={`voice-provisional-${key}`}>
                    Provisional {key}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>

          {(error || issues.length > 0) && (
            <div
              className="guided-feedback danger"
              role="alert"
              tabIndex={-1}
              ref={editFeedback}
            >
              <strong>
                {issues.length
                  ? t("characters.library.check")
                  : t("characters.request_failed.title")}
              </strong>
              {error && <p>{t(error)}</p>}
              {issues.length > 0 && (
                <p>
                  {issues.includes("markup_rejected")
                    ? t("characters.library.markup")
                    : issues.includes("combined_text_too_long") ||
                        issues.includes("spec_too_large")
                      ? t("characters.library.text_length")
                      : t("characters.library.invalid_spec")}
                </p>
              )}
              {error === "characters.draft_failed.version_conflict" && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const latest = records?.find(
                      (record) => record.id === selected.id,
                    );
                    if (latest) {
                      setSelected(latest);
                      setDraft(structuredClone(latest.spec));
                      setError(null);
                    }
                  }}
                >
                  {t("characters.library.load_latest")}
                </Button>
              )}
            </div>
          )}

          <ActionBar
            className="character-editor-footer"
            primary={
              <Button type="submit" pending={pending}>
                Save free edit
              </Button>
            }
            secondary={[
              <Button
                key="cancel"
                variant="secondary"
                disabled={pending}
                onClick={close}
              >
                Cancel
              </Button>,
            ]}
          />
        </form>
      )}
      {deleting && (
        <div className="settings-scrim">
          <div
            className="settings-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Delete character"
            onKeyDown={(e) => {
              if (e.key === "Escape" && !pending) {
                setDeleting(null);
                setError(null);
              }
              if (e.key === "Tab") {
                const buttons =
                  e.currentTarget.querySelectorAll<HTMLButtonElement>("button");
                if (
                  !e.shiftKey &&
                  document.activeElement === buttons[buttons.length - 1]
                ) {
                  e.preventDefault();
                  buttons[0].focus();
                }
                if (e.shiftKey && document.activeElement === buttons[0]) {
                  e.preventDefault();
                  buttons[buttons.length - 1].focus();
                }
              }
            }}
          >
            <h2>Delete {deleting.spec.info.name}?</h2>
            {error && (
              <Feedback
                tone="danger"
                blocking
                title={t("characters.request_failed.title")}
              >
                <p>{t(error)}</p>
              </Feedback>
            )}
            <p>
              Future choices use a safe default. Previous lessons retain their
              saved version.
            </p>
            <ActionFooter>
              <Button
                disabled={pending}
                variant="secondary"
                onClick={() => {
                  setDeleting(null);
                  setError(null);
                  title.current?.focus();
                }}
              >
                {t("common.cancel")}
              </Button>
              <Button
                autoFocus
                pending={pending}
                onClick={() => {
                  setPending(true);
                  void characterLibrary
                    .delete(deleting.id)
                    .then(() => {
                      setRecords((current) =>
                        current!.filter((r) => r.id !== deleting.id),
                      );
                      setDeleting(null);
                      title.current?.focus();
                    })
                    .catch((err) => setError(failure(err)))
                    .finally(() => setPending(false));
                }}
              >
                {t("characters.library.confirm_delete")}
              </Button>
            </ActionFooter>
          </div>
        </div>
      )}
    </section>
  );
}

/** The two ways to start a character; the guided chat leads when it is on. */
function CharacterEntry({
  chat,
  create,
}: {
  chat: ComponentProps<typeof ActionBar>["primary"] | null;
  create: NonNullable<ComponentProps<typeof ActionBar>["secondary"]>[number];
}) {
  return chat ? (
    <ActionBar primary={chat} secondary={[create]} />
  ) : (
    <Cluster justify="end">{create}</Cluster>
  );
}
