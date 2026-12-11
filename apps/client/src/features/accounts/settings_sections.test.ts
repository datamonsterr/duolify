import { expect, it } from "vitest";
import {
  legacySections,
  sectionFields,
  sectionIds,
  settingNames,
} from "./settings-sections";
import { emptySettings } from "./learner-context";

it("lists the seven sections in order", () => {
  expect(sectionIds).toEqual([
    "account",
    "learning",
    "appearance",
    "notifications",
    "privacy",
    "billing",
    "about",
  ]);
});

it("puts every settings field in exactly one section", () => {
  const placed = sectionIds.flatMap((id) => sectionFields[id]);
  expect([...placed].sort()).toEqual([...settingNames].sort());
  expect(new Set(placed).size).toBe(placed.length);
});

it("covers every editable field of the settings contract", () => {
  // `single_key_shortcuts` is edited in the shortcut help; `learner_id` is not a setting.
  const contract = Object.keys(emptySettings()).filter(
    (key) => !["learner_id", "single_key_shortcuts"].includes(key),
  );
  expect([...settingNames].sort()).toEqual(contract.sort());
});

it("maps each legacy hash to a section", () => {
  expect(legacySections).toEqual({
    look: "appearance",
    audio: "learning",
    goals: "learning",
    privacy: "privacy",
    account: "account",
  });
});
