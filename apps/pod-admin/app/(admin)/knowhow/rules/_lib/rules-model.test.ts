import { describe, expect, it } from "vitest";
import {
  ruleMarkOf,
  ruleScopeKey,
  rulesOf,
  type RuleSourceLike,
} from "./rules-model";

/**
 * A rule's marks name the exception only (founder, 10 Dec 2026): Off, then
 * Draft; a review date rides its second line. Driven from rows shaped as
 * `skills.list` returns them (the rule blob in `metadata.rule`).
 */

function row(over: Partial<RuleSourceLike> & { id: string }): RuleSourceLike {
  return {
    name: over.id,
    approved: true,
    scope: "pod",
    workspaceId: null,
    category: "rule",
    metadata: {},
    ...over,
  };
}

describe("a rule's one mark", () => {
  const [plain, draft, off, offDraft] = rulesOf([
    row({ id: "plain" }),
    row({ id: "draft", metadata: { rule: { draft: true } } }),
    row({ id: "off", approved: false }),
    row({
      id: "off-draft",
      approved: false,
      metadata: { rule: { draft: true } },
    }),
  ]);

  it("is none for a rule in effect (never On, never Guidance)", () => {
    expect(ruleMarkOf(plain!)).toBeNull();
  });

  it("is Must for a hard line in effect, and Off and Draft come first (backend#1847)", () => {
    const [must, offMust] = rulesOf([
      row({ id: "must", metadata: { strength: "must" } }),
      row({ id: "off-must", approved: false, metadata: { strength: "must" } }),
    ]);
    expect(ruleMarkOf(must!)).toBe("must");
    expect(ruleMarkOf(offMust!)).toBe("off");
    // Only the literal "must" hardens a rule (data, not trust).
    const [loose] = rulesOf([row({ id: "x", metadata: { strength: "MUST" } })]);
    expect(ruleMarkOf(loose!)).toBeNull();
  });

  it("is Draft for a rule that cannot fire, Off for one turned off, Off first", () => {
    expect(ruleMarkOf(draft!)).toBe("draft");
    expect(ruleMarkOf(off!)).toBe("off");
    expect(ruleMarkOf(offDraft!)).toBe("off");
  });

  it("carries the review date and the skill it joins from the row", () => {
    const [r] = rulesOf([
      row({
        id: "r",
        metadata: {
          rule: { expiresAt: "2027-01-15T00:00:00.000Z", factSkillId: "s1" },
        },
      }),
    ]);
    expect(r?.reviewBy).toBe("2027-01-15T00:00:00.000Z");
    expect(r?.factSkillId).toBe("s1");
  });

  it("filters by the one Where key", () => {
    expect(ruleScopeKey({ scope: "workspace", workspaceId: "w1" })).toBe("w1");
    expect(ruleScopeKey({ scope: "user", workspaceId: null })).toBe("user");
  });
});
