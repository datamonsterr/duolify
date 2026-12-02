import { useState } from "react";
import { GuidedCharacterCreate } from "../../characters/GuidedCharacterCreate";
import type { CharacterRecord } from "../../characters/library";
import {
  resetMascotCharacters,
  useOwnCharacters,
} from "../../characters/ownCharacters";
import { BlockRenderer, type ActionValue } from "./blocks/BlockRenderer";
import type { BuilderAction } from "./protocol";
import { localTurn } from "./briefState";

/** Most owned Characters offered at once; the rest are reachable from the library. */
const SHOWN = 5;

const nameOf = (record: CharacterRecord) =>
  record.document?.info.name?.trim() || record.spec.info.name || record.id;

/**
 * Who guides the lessons. Owned Characters come first, then Create one (the free guided
 * creation chat opened inline, never a route change) and an explicit No character. Selecting
 * reports the Character id, or `null` for plain narration; `undefined` means the Learner has not
 * chosen yet and is shown as No character, which the brief then records as explicit none.
 * Saving a new Character selects it. Closing the creator changes nothing, so the brief and
 * the selection survive a cancel.
 */
export function GuidePicker({
  sessionId,
  selected,
  onSelect,
  disabled,
}: {
  sessionId: string;
  selected: string | null | undefined;
  onSelect: (id: string | null) => void;
  disabled?: boolean;
}) {
  const owned = useOwnCharacters();
  const [created, setCreated] = useState<CharacterRecord[]>([]);
  const records = [
    ...(Array.isArray(owned) ? owned : []).filter(
      (r) => !created.some((c) => c.id === r.id),
    ),
    ...created,
  ];
  const names = new Map(records.map((r) => [r.id, nameOf(r)]));
  // The chosen Character always shows, even beyond the first few.
  const shown = records.slice(0, SHOWN);
  const chosen = records.find((r) => r.id === selected);
  if (chosen && !shown.includes(chosen)) shown[shown.length - 1] = chosen;
  const turn = localTurn(sessionId, "guide", {
    type: "ask.character",
    action: "select_character",
    target: "character_id",
    payload: {
      checkpoint_id: "character_id",
      character_refs: shown.map((r) => ({ id: r.id, version: r.version })),
      selected_id: typeof selected === "string" ? selected : null,
      has_more: records.length > shown.length,
    },
  });
  // The block also offers Create one; it needs its own action on the same block.
  const block = turn.blocks[0];
  block.actions.push({
    action_id: "a-guide-create_character",
    kind: "create_character",
    expected_session_revision: 0,
    target_ids: ["character_id"],
  });
  const act = (action: BuilderAction, value?: ActionValue) => {
    if (action.kind !== "select_character" || disabled) return;
    onSelect(typeof value === "string" ? value : null);
  };
  return (
    <BlockRenderer
      turn={turn}
      onAction={act}
      disabled={disabled}
      labelForId={(id) => names.get(id) ?? id}
      renderCreateCharacter={(close) => (
        <GuidedCharacterCreate
          onClose={close}
          onSaved={(record) => {
            resetMascotCharacters();
            setCreated((list) => [
              ...list.filter((c) => c.id !== record.id),
              record,
            ]);
            onSelect(record.id);
          }}
        />
      )}
    />
  );
}
