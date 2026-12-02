import type { ReactNode } from "react";
import type {
  BuilderAction,
  BuilderActionKind,
  BuilderBlock,
  BuilderPayloads,
} from "../protocol";
import { blockCopy, type BlockCopy } from "./messages";
export type ActionValue = string | number | string[] | null | { other: string };
export type BlockOptions = {
  onAction?: (action: BuilderAction, value?: ActionValue) => void;
  disabled?: boolean;
  copy?: BlockCopy;
  renderCharacter?: (
    ref: BuilderPayloads["ask.character"]["character_refs"][number],
  ) => ReactNode;
  /** Shown after Create one; close returns to the picker without losing selection. */
  renderCreateCharacter?: (close: () => void) => ReactNode;
  renderLessonThumbnail?: (
    lesson: BuilderPayloads["preview.lesson"],
  ) => ReactNode;
  labelForId?: (id: string) => string;
  /** Option shown as chosen when a single-choice step is reopened. */
  selectedId?: string;
};
export type Props<K extends BuilderBlock["type"]> = BlockOptions & {
  block: Extract<BuilderBlock, { type: K }>;
};
export const copyFor = (props: BlockOptions) => props.copy ?? blockCopy;
export const labelFor = (props: BlockOptions, id: string) =>
  props.labelForId?.(id) ?? id.replace(/[-_]/g, " ");
export const actionFor = (block: BuilderBlock, kind: BuilderActionKind) =>
  block.actions.find((action) => action.kind === kind);
export function ActionButton({
  block,
  kind,
  children,
  value,
  secondary = false,
  compact = false,
  actionId,
  ...props
}: BlockOptions & {
  block: BuilderBlock;
  kind: BuilderActionKind;
  children: ReactNode;
  value?: ActionValue;
  secondary?: boolean;
  compact?: boolean;
  actionId?: string;
}) {
  const action = block.actions.find(
    (action) =>
      action.kind === kind &&
      (actionId === undefined || action.action_id === actionId),
  );
  if (!action) return null;
  return (
    <button
      type="button"
      className={`bb-button${secondary ? " bb-secondary" : ""}${compact ? " bb-compact" : ""}`}
      disabled={props.disabled || !props.onAction}
      onClick={() => props.onAction?.(action, value)}
    >
      {children}
    </button>
  );
}
const paths = {
  check: "M5 12.5l4.5 4.5L19 7.5",
  plus: "M12 5v14M5 12h14",
  right: "M9 5l7 7-7 7",
  list: "M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01",
  retry: "M4 4v6h6M5.5 15A8 8 0 1 0 7 7.5L4 10",
  alert: "M12 3 2 20.5h20zM12 10v4.5M12 17.5h.01",
  spin: "M12 3a9 9 0 1 1-9 9",
  flag: "M5 21V4M5 4h11l-2 4 2 4H5",
  eye: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
};
export function Icon({
  name,
  small = false,
}: {
  name: keyof typeof paths | "stop";
  small?: boolean;
}) {
  return (
    <svg
      className={`bb-icon${small ? " bb-small" : ""}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      {name === "stop" ? (
        <rect x="6" y="6" width="12" height="12" rx="2" />
      ) : (
        <path d={paths[name]} />
      )}
    </svg>
  );
}
export function StateDot({
  state,
  index,
}: {
  state: "done" | "now" | "next";
  index?: number;
}) {
  return (
    <span className={`bb-dot bb-${state}`} aria-hidden="true">
      {state === "done" ? <Icon name="check" small /> : index}
    </span>
  );
}
