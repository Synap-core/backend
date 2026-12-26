import { describe, expect, it } from "vitest";
import { isRuleSkill } from "@synap-core/types/skill-rule";
import { toolItems, type SkillLike } from "../../tools/_lib/tools-model";
import { rulesOf } from "../../../_lib/knowhow/rules-model";

/**
 * Each skills row has ONE home (founder, 10–11 Dec 2026): a rule under
 * Know-how › Rules, an instruction under Know-how › Skills, code under Tools.
 * The defect this guards first appeared in Tools: `rules/ui-rules`, a plain
 * instruction skill in the `rules/` namespace with no `metadata.rule`, was
 * listed as a Tool because the list knew a rule only by `metadata.rule`
 * (founder, 19 Nov 2026). Instructions now leave Tools, so the same hole
 * would reopen in Skills.
 *
 * Rules and Tools are driven through their real list builders (`rulesOf`,
 * `toolItems`) from rows shaped as `skills.list` returns them. Skills come
 * filed by the pod (`knowhow.overview`: `isRuleSkill` makes a row a rule, any
 * other instruction a skill), so `inSkills` states that filing. Not
 * covered, measured: a rule whose row carries none of the three marks
 * (category, `metadata.rule`, a `rules/` slug) cannot be told from a skill,
 * and is listed as one.
 */

function skill(over: Partial<SkillLike> & { id: string }): SkillLike {
  return {
    name: over.id,
    kind: "instruction",
    approved: true,
    scope: "pod",
    workspaceId: null,
    slug: null,
    metadata: {},
    category: null,
    ...over,
  };
}

const RULES = [
  // The one the founder saw as a "Tool": no category, no metadata.rule.
  skill({ id: "ui-rules", slug: "rules/ui-rules" }),
  skill({ id: "category-rule", category: "rule" }),
  skill({
    id: "loop-rule",
    category: "rule",
    metadata: { rule: { intent: "Always title in one phrase" } },
  }),
  skill({ id: "metadata-only", metadata: { rule: { intent: "x" } } }),
];
const INSTRUCTIONS = [
  skill({ id: "how-to-write", slug: "house/writing" }),
  skill({ id: "a-rules-word", slug: "playbooks/rules-of-thumb" }),
];
const CODE = [skill({ id: "code-skill", kind: "code", slug: "tools/scrape" })];
const ALL = [...RULES, ...INSTRUCTIONS, ...CODE];

const inSkills = () =>
  ALL.filter((s) => s.kind === "instruction" && !isRuleSkill(s)).map(
    (s) => s.id
  );
const inRules = () => rulesOf(ALL).map((r) => r.id);
const inTools = () =>
  toolItems({ compositions: null, cards: null, skills: ALL }).map((i) => i.id);

describe("one home per skills row", () => {
  it("no rule reaches Know-how › Skills, whichever mark it carries", () => {
    const ids = inSkills();
    for (const r of RULES) expect(ids, r.id).not.toContain(r.id);
  });

  it("every instruction does, and nothing else (the scan is not vacuous)", () => {
    expect(inSkills().sort()).toEqual(INSTRUCTIONS.map((s) => s.id).sort());
  });

  it("every rule reaches Rules instead, and no skill does", () => {
    expect(inRules().sort()).toEqual(RULES.map((r) => r.id).sort());
  });

  it("Tools keeps only the code: no rule, no instruction", () => {
    expect(inTools()).toEqual(CODE.map((s) => s.id));
  });

  it("each row is in exactly one list", () => {
    const placed = [...inSkills(), ...inRules(), ...inTools()];
    expect(placed.sort()).toEqual(ALL.map((s) => s.id).sort());
  });

  it("a slug that only mentions rules is not one", () => {
    expect(isRuleSkill({ slug: "playbooks/rules-of-thumb" })).toBe(false);
    expect(isRuleSkill({ slug: " rules/x" })).toBe(true);
  });
});
