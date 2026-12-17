import { describe, expect, it } from "vitest";
import { buildObjectActionTitle } from "../vocabulary/index.js";
import {
  isRuleSkill,
  skillObjectKind,
  skillTitleName,
  RULE_CATEGORY,
  RULE_STRENGTHS,
  isRuleStrength,
  readRuleStrength,
  withRuleStrength,
} from "./index.js";

/**
 * The one rule predicate and what a rule is called by. The title these feed
 * is the founder's review line for a rule edit (proposal 0a641510 read
 * "Update Tool" for an edit of `rules/work-units`).
 */
describe("isRuleSkill / skillObjectKind", () => {
  it("any of the three marks makes a rule", () => {
    expect(isRuleSkill({ category: RULE_CATEGORY })).toBe(true);
    expect(isRuleSkill({ metadata: { rule: { intent: "x" } } })).toBe(true);
    expect(isRuleSkill({ slug: " rules/x" })).toBe(true);
    expect(skillObjectKind({ slug: "rules/work-units" })).toBe("rule");
  });

  it("none of them: a skill (a Tool) whose kind is not known", () => {
    expect(isRuleSkill({ slug: "playbooks/rules-of-thumb" })).toBe(false);
    expect(isRuleSkill({ metadata: { rule: null }, category: "crm" })).toBe(
      false
    );
    expect(skillObjectKind({ slug: "house-style" })).toBe("skill");
  });

  it("an instruction is a Skill (Know-how's); code runs, so it stays a Tool (founder, 10–11 Dec 2026)", () => {
    expect(skillObjectKind({ slug: "house-style", kind: "instruction" })).toBe(
      "instruction_skill"
    );
    for (const kind of ["code", "declarative", "builtin"])
      expect(skillObjectKind({ slug: "x", kind }), kind).toBe("skill");
    // A rule stays a rule whatever its kind (wrong rule: kind first).
    expect(
      skillObjectKind({ slug: "rules/work-units", kind: "instruction" })
    ).toBe("rule");
  });
});

describe("skillTitleName", () => {
  it("a `rules/` ref names the rule, not its machine-token name", () => {
    expect(
      skillTitleName({ slug: "rules/work-units", name: "rules_work_units" })
    ).toBe("work-units");
  });

  it("any other skill, or a bare `rules/`: its name", () => {
    expect(skillTitleName({ slug: "house-style", name: "House style" })).toBe(
      "House style"
    );
    expect(skillTitleName({ slug: "rules/", name: "Rules" })).toBe("Rules");
    expect(skillTitleName({ name: "  " })).toBeUndefined();
  });

  it("composes through the title door into the line the founder reviews", () => {
    const rule = { slug: "rules/work-units", name: "rules_work_units" };
    expect(
      buildObjectActionTitle({
        action: "update",
        objectKind: skillObjectKind(rule),
        objectName: skillTitleName(rule),
        locale: "en",
      })
    ).toBe('Update Rule "work-units"');
  });
});

describe("a rule's strength (readRuleStrength / withRuleStrength)", () => {
  it("only a literal stored 'must' is a Must; anything else is guidance", () => {
    expect(readRuleStrength({ strength: "must" })).toBe("must");
    expect(readRuleStrength({})).toBe("guidance");
    expect(readRuleStrength(null)).toBe("guidance");
    expect(readRuleStrength({ strength: "MUST" })).toBe("guidance");
    expect(readRuleStrength({ strength: true })).toBe("guidance");
    // Not inside the loop blob: a strength stored there is not read.
    expect(readRuleStrength({ rule: { strength: "must" } })).toBe("guidance");
  });

  it("must writes the key, guidance removes it, the rest is carried", () => {
    const bag = { rule: { intent: "x" }, autoLoad: false };
    expect(withRuleStrength(bag, "must")).toEqual({ ...bag, strength: "must" });
    expect(withRuleStrength({ ...bag, strength: "must" }, "guidance")).toEqual(
      bag
    );
    expect(withRuleStrength(null, "guidance")).toEqual({});
    // Pure: the input bag is not mutated.
    expect(bag).toEqual({ rule: { intent: "x" }, autoLoad: false });
  });

  it("the strengths, guidance first (the default)", () => {
    expect(RULE_STRENGTHS[0]).toBe("guidance");
    expect(isRuleStrength("must")).toBe(true);
    expect(isRuleStrength("hard")).toBe(false);
  });
});
