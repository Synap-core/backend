/**
 * WHEN in words: a fact rule narrowed by `where` says so. Left out, "A goal
 * that ends frees what waited on it" reads as acting on every edit of a goal.
 */
import { describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
});

import {
  BUILT_IN_REACTIONS,
  isFactWhen,
  type ReactionDeclaration,
} from "@synap/jobs/utils/reactions.js";
import { FACT_WHERE_WORDS, reactionWhenWords } from "../list-reaction-rules.js";

const narrowed = BUILT_IN_REACTIONS.flatMap((r) =>
  isFactWhen(r.when) && r.when.where ? [{ rule: r, where: r.when.where }] : []
);
const whenOf = (id: string) =>
  reactionWhenWords(BUILT_IN_REACTIONS.find((r) => r.id === id)!);

describe("reactionWhenWords: what narrows a fact rule", () => {
  // Remove one entry of FACT_WHERE_WORDS and this names its key.
  it("every `where` key a built-in rule uses has its words, and none is stale", () => {
    const used = new Set(narrowed.flatMap((n) => Object.keys(n.where)));
    expect(used.size).toBeGreaterThanOrEqual(5);
    expect(Object.keys(FACT_WHERE_WORDS).sort()).toEqual([...used].sort());
  });

  it.each(narrowed.map((n) => [n.rule.id, n] as const))(
    "%s says what it is narrowed to",
    (_id, { rule, where }) => {
      const words = reactionWhenWords(rule);
      for (const [key, values] of Object.entries(where)) {
        expect(words).toContain(FACT_WHERE_WORDS[key]!(values));
      }
    }
  );

  it("reads as a sentence a person understands", () => {
    expect(whenOf("builtin:ended-goal-tells-waiting")).toMatch(
      /^"Goal updated" happens and its status becomes /
    );
    expect(whenOf("builtin:outside-fact-moves-its-work")).toMatch(
      /and it can change work in this pod$/
    );
  });

  it("a declared rule's own key is said too, never dropped", () => {
    const declared = {
      ...BUILT_IN_REACTIONS[0]!,
      when: {
        on: "fact",
        type: ["track.update.completed"],
        where: { some_key: ["a", "b"] },
      },
    } as ReactionDeclaration;
    expect(reactionWhenWords(declared)).toContain("and its some key is a or b");
  });
});
