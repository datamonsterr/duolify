import type { ReactNode } from "react";
import { Icon as DesignIcon, type IconName } from "../../../design/Icon";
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
export function Icon({
  name,
  small = false,
}: {
  name: IconName;
  small?: boolean;
}) {
  return (
    <DesignIcon name={name} className={`bb-icon${small ? " bb-small" : ""}`} />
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
