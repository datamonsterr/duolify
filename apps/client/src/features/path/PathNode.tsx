import { Link } from "@tanstack/react-router";
import { applyPathCompletionMotion } from "./completionMotion";
import { Icon } from "../design/Icon";
import { useUiPreferences } from "../design/localization/Preferences";
import {
  nodeFocusable,
  nodeIcon,
  nodeKind,
  nodeStatus,
  type LessonState,
  type NodeContext,
  type NodeKind,
} from "./nodeState";

export type PathLesson = {
  id: string;
  title: string;
  goal?: string;
  state: LessonState;
  reused?: boolean;
};

/** C4 Learn path node and its row text. State is always in text; the icon repeats it. */
export function PathNode({
  lesson,
  index,
  ctx,
  owner,
  courseId,
  returnTo,
  onPrepare,
}: {
  lesson: PathLesson;
  index: number;
  ctx: NodeContext;
  owner: string;
  courseId: string;
  returnTo: string;
  onPrepare: (lessonId: string) => void;
}) {
  const { t } = useUiPreferences();
  const kind = nodeKind(lesson.state, ctx);
  const n = index + 1;
  const icon = <Icon name={nodeIcon[kind]} />;
  const cls = `node ${kind === "ready" ? "ready" : kind}`;
  const label = labelFor(kind, lesson, n, ctx, t);
  let node;
  if (!nodeFocusable(kind)) {
    // Locked, generating and offline: plain image, no tab stop, state spelled out in the row text.
    node = (
      <span className={cls} role="img" aria-label={label}>
        {icon}
      </span>
    );
  } else if (kind === "current" || kind === "done") {
    node = (
      <Link
        className={cls}
        ref={(element) => {
          if (element)
            applyPathCompletionMotion(
              element,
              owner,
              courseId,
              lesson.id,
              kind,
            );
        }}
        to="/lesson/$lessonId"
        params={{ lessonId: lesson.id }}
        search={{ returnTo }}
        aria-label={label}
      >
        {icon}
        {kind === "current" && (
          <Icon name="lock" className="path-motion-lock" />
        )}
      </Link>
    );
  } else if (kind === "needs-credits") {
    node = (
      <Link className={cls} to="/credits" aria-label={label}>
        {icon}
      </Link>
    );
  } else {
    node = (
      <button
        type="button"
        className={cls}
        onClick={() => onPrepare(lesson.id)}
        disabled={kind === "ready" && !ctx.directPrepare}
        aria-label={label}
      >
        {icon}
      </button>
    );
  }
  const status = nodeStatus(kind, ctx);
  return (
    <>
      {node}
      <div className="node-body">
        <strong>
          <bdi>{lesson.title}</bdi>
        </strong>
        {ctx.saved && (
          <div>
            <span className="saved-offline-tag">{t("path.saved_offline")}</span>
          </div>
        )}
        {lesson.goal ? (
          <div className="lesson-goal muted">
            <bdi>{lesson.goal}</bdi>
          </div>
        ) : null}
        <div className="muted" data-node-state={kind}>
          {status}
        </div>
        {kind === "locked" && lesson.state === "locked" && (
          <div className="muted">{t("path.locked_reason")}</div>
        )}
        {lesson.reused && lesson.state !== "done" && (
          <div className="muted" data-testid="lesson-reused">
            {t("path.reused")}
          </div>
        )}
        {(kind === "ready" || kind === "failed" || kind === "needs-credits") &&
          ctx.directPrepare && (
            <button
              type="button"
              className="duo-button secondary sm2"
              onClick={() => onPrepare(lesson.id)}
              disabled={ctx.preparing}
            >
              {ctx.preparing ? t("path.preparing") : t("path.prepare")}
            </button>
          )}
      </div>
      {kind === "current" && (
        <span className="path-start" aria-hidden="true">
          {t("path.start_short")}
        </span>
      )}
    </>
  );
}

type Translate = ReturnType<typeof useUiPreferences>["t"];

function labelFor(
  kind: NodeKind,
  lesson: PathLesson,
  n: number,
  ctx: NodeContext,
  tr: Translate,
) {
  switch (kind) {
    case "done":
      return tr("path.review", { index: n, name: lesson.title });
    case "current":
      return tr("path.start", { name: lesson.title });
    case "ready":
      return ctx.directPrepare
        ? `Lesson ${n}, ${lesson.title}, ready to prepare`
        : `Ready to generate: ${lesson.title}`;
    case "generating":
      return `Lesson ${n}, preparing`;
    case "failed":
      return `Lesson ${n}, ${lesson.title}, preparation failed. Retry`;
    case "needs-credits":
      return `Lesson ${n}, ${lesson.title}, needs credits. Open credits`;
    case "offline":
      return `Lesson ${n}, ${lesson.title}, not saved offline. Connect to open`;
    case "locked":
      return tr("path.locked_help", { index: n, name: lesson.title });
  }
}
