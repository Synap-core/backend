import { describe, expect, it } from "vitest";
import {
  approvedByIdOf,
  isMust,
  needsLookOf,
  ruleDaysLeft,
  ruleGroupsOf,
  ruleListRowsOf,
  ruleMarkOf,
  ruleSkillIsOff,
  ruleScopeKey,
  rulesOf,
  type RuleSourceLike,
} from "./rules-model";
import type { OverviewItemLike } from "./knowhow-model";

/**
 * A rule's marks name the exception only (founder, 10 Dec 2026): Off, then
 * Draft, then "its skill is off"; a review date rides its second line, and
 * Must is its strength, drawn apart. Driven from rows shaped as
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

  it("never makes Must a state mark: Must is its strength, drawn apart (backend#1847)", () => {
    const [must, offMust] = rulesOf([
      row({ id: "must", metadata: { strength: "must" } }),
      row({ id: "off-must", approved: false, metadata: { strength: "must" } }),
    ]);
    expect(ruleMarkOf(must!)).toBeNull();
    expect(isMust(must!)).toBe(true);
    expect(ruleMarkOf(offMust!)).toBe("off");
    // Only the literal "must" hardens a rule (data, not trust).
    const [loose] = rulesOf([row({ id: "x", metadata: { strength: "MUST" } })]);
    expect(isMust(loose!)).toBe(false);
  });

  it("is 'its skill is off' for a rule in effect that joins a skill that is off", () => {
    const [joins, joinsDraft, joinsHidden, alone] = rulesOf([
      row({ id: "j", metadata: { rule: { factSkillId: "s-off" } } }),
      row({
        id: "jd",
        metadata: { rule: { draft: true, factSkillId: "s-off" } },
      }),
      row({ id: "jh", metadata: { rule: { factSkillId: "s-unseen" } } }),
      row({ id: "a" }),
    ]);
    const approved = approvedByIdOf([
      { id: "s-off", approved: false },
      { id: "s-on", approved: true },
    ]);
    const mark = (r: typeof joins) =>
      ruleMarkOf(r!, ruleSkillIsOff(r!, approved));
    expect(mark(joins)).toBe("skill-off");
    // Draft comes first: it cannot fire at all.
    expect(mark(joinsDraft)).toBe("draft");
    // A skill the reader cannot see is unknown, never "off".
    expect(mark(joinsHidden)).toBeNull();
    expect(mark(alone)).toBeNull();
    expect(
      ruleSkillIsOff(joins!, approvedByIdOf([{ id: "s-off", approved: true }]))
    ).toBe(false);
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
    expect(r?.until).toBe("2027-01-15T00:00:00.000Z");
    expect(r?.factSkillId).toBe("s1");
  });

  it("filters by the one Where key", () => {
    expect(ruleScopeKey({ scope: "workspace", workspaceId: "w1" })).toBe("w1");
    expect(ruleScopeKey({ scope: "user", workspaceId: null })).toBe("user");
  });
});

/** The Rules list, from rows shaped as `knowhow.overview` returns them. */
const NOW = Date.parse("2026-12-20T12:00:00.000Z");
const inDays = (n: number) => new Date(NOW + n * 86_400_000).toISOString();

function item(
  id: string,
  over: Partial<OverviewItemLike> = {}
): OverviewItemLike {
  return {
    id,
    kind: "rule",
    name: id,
    slug: null,
    when: null,
    appliesIn: { kind: "everywhere" },
    delivery: "every-turn",
    everyTurnBecause: [],
    ...over,
  };
}

describe("the Rules list", () => {
  it("is the overview's rules, grouped Everywhere, spaces by name, Only me", () => {
    const rows = ruleListRowsOf([
      item("mine", { appliesIn: { kind: "person", userId: "u" } }),
      item("zed", { appliesIn: { kind: "space", workspaceId: "z" } }),
      item("a-skill", { kind: "skill" }),
      item("abc", { appliesIn: { kind: "space", workspaceId: "a" } }),
      item("all"),
    ]);
    const names: Record<string, string> = { a: "Brand", z: "CRM" };
    expect(
      ruleGroupsOf(rows, (k) => names[k] ?? k).map((g) => [
        g.where,
        g.rows.map((r) => r.id),
      ])
    ).toEqual([
      ["pod", ["all"]],
      ["a", ["abc"]],
      ["z", ["zed"]],
      ["user", ["mine"]],
    ]);
  });

  it("says a rule ends within seven days, and not before", () => {
    expect(ruleDaysLeft({ until: inDays(7) }, NOW)).toBe(7);
    expect(ruleDaysLeft({ until: inDays(0.5) }, NOW)).toBe(1);
    expect(ruleDaysLeft({ until: inDays(8) }, NOW)).toBeNull();
    expect(ruleDaysLeft({ until: inDays(-1) }, NOW)).toBeNull();
    expect(ruleDaysLeft({ until: null }, NOW)).toBeNull();
  });

  it("asks for the person only on the exceptions, one reason each", () => {
    const rows = ruleListRowsOf([
      item("fine"),
      item("later", { expiresAt: inDays(30) }),
      item("off", { delivery: "off" }),
      item("off-skill-off", { delivery: "off", blockedBy: "skill-off" }),
      item("auto", { automationFailing: true }),
      item("long", { skipped: "too-long" }),
      item("skill-off", { blockedBy: "skill-off", factSkillId: "s" }),
      item("soon", { expiresAt: inDays(3), skipped: "no-room" }),
      item("gone", { delivery: "ended", expiresAt: inDays(-3) }),
    ]);
    expect(needsLookOf(rows, NOW).map((l) => [l.row.id, l.why])).toEqual([
      ["gone", "ended"],
      ["soon", "ending"],
      ["skill-off", "skill-off"],
      ["long", "skipped"],
      ["auto", "automation"],
    ]);
  });
});
