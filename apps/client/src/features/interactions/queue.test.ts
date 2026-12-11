import { describe, expect, it } from "vitest";
import { pendingCards } from "./queue";
import type { Interaction } from "../player/manifest";

const idea = [{ id: "k1", text: "t" }];
const cards: Interaction[] = [
  {
    kind: "guess_first",
    slide_id: "s1",
    checkpoint_id: "interaction-guess_first",
    prompt: "g",
    choices: ["a", "b"],
    answer_index: 0,
  },
  {
    kind: "explain_why",
    slide_id: "s3",
    checkpoint_id: "interaction-explain_why",
    prompt: "e",
    key_ideas: idea,
    model_answer: "m",
  },
  {
    kind: "free_recall",
    slide_id: "s3",
    checkpoint_id: "interaction-free_recall",
    prompt: "f",
    key_ideas: idea,
    model_answer: "m",
  },
];

describe("pendingCards", () => {
  it("queues Explain why and Free recall in order when the worked example is the final Slide", () => {
    const done = new Set<string>();
    expect(
      pendingCards(cards, "s3", false, done, "l").map((c) => c.kind),
    ).toEqual(["explain_why", "free_recall"]);
    done.add("l:interaction-explain_why");
    expect(
      pendingCards(cards, "s3", false, done, "l").map((c) => c.kind),
    ).toEqual(["free_recall"]);
  });

  it("keeps the opening card apart from the closing cards", () => {
    expect(pendingCards(cards, "s1", true, new Set(), "l")).toHaveLength(1);
    expect(pendingCards(cards, "s1", false, new Set(), "l")).toHaveLength(0);
    expect(pendingCards(undefined, "s1", true, new Set(), "l")).toEqual([]);
  });
});
