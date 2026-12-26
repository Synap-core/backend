import { describe, expect, it } from "vitest";
import {
  capped,
  declaredSkillRefs,
  knowhowHref,
  knowhowSkillsOf,
  personalitiesLoading,
  personalityParts,
  ruleFactsOf,
  rulesUsingSkill,
  skillReach,
  skillGroupsOf,
  skillListRowsOf,
  type OverviewItemLike,
  whereKeyOf,
  whereLabel,
  whereOptions,
  type KnowhowSkillSource,
  type KnowhowSpaceLike,
} from "./knowhow-model";

/**
 * Know-how's rules, driven from rows shaped as `skills.list`,
 * `workspaces.list` and `personalities.list` return them. Each fixture row
 * is chosen where the candidate rules DISAGREE (rules/guards-and-tests): a
 * pod skill a space declares (own-space only vs any space), a rule of kind
 * instruction (kind only vs rule predicate), a `system/`-prefixed row named
 * by a bare ref (exact match vs the one expansion).
 */

const BRAND = "11111111-1111-4111-8111-111111111111";
const SALES = "22222222-2222-4222-8222-222222222222";

function skill(
  over: Partial<KnowhowSkillSource> & { id: string }
): KnowhowSkillSource {
  return {
    name: over.id,
    slug: null,
    kind: "instruction",
    description: null,
    approved: true,
    scope: "pod",
    workspaceId: null,
    alwaysOn: false,
    agentTypes: null,
    metadata: {},
    category: null,
    ...over,
  };
}

function space(id: string, name: string, skills?: unknown): KnowhowSpaceLike {
  return {
    id,
    name,
    settings: skills === undefined ? {} : { onboarding: { skills } },
  };
}

describe("where a row applies", () => {
  it("is the pod, one person, or its space (a space id alone means the space)", () => {
    expect(whereKeyOf({ scope: "pod", workspaceId: null })).toBe("pod");
    expect(whereKeyOf({ scope: "user", workspaceId: null })).toBe("user");
    expect(whereKeyOf({ scope: "workspace", workspaceId: BRAND })).toBe(BRAND);
    expect(whereKeyOf({ scope: null, workspaceId: BRAND })).toBe(BRAND);
  });

  it("names it in one word each, the space by its name", () => {
    const words = {
      everywhere: "Everywhere",
      onlyYou: "Only me",
      aSpace: "A space",
    };
    const name = (id: string) => (id === BRAND ? "Brand" : undefined);
    expect(whereLabel("pod", name, words)).toBe("Everywhere");
    expect(whereLabel("user", name, words)).toBe("Only me");
    expect(whereLabel(BRAND, name, words)).toBe("Brand");
    // A space the reader cannot name is still a space, never its id.
    expect(whereLabel(SALES, name, words)).toBe("A space");
  });

  it("offers as filter values only the scopes the rows are in, with counts", () => {
    const opts = whereOptions(
      [{ where: "pod" }, { where: BRAND }, { where: BRAND }],
      (k) => k
    );
    expect(opts).toEqual([
      { id: "pod", label: "pod", count: 1 },
      { id: BRAND, label: BRAND, count: 2 },
    ]);
  });
});

describe("skillReach — how a skill reaches an agent", () => {
  const brandDeclares = (mode: string, when?: string) =>
    space(BRAND, "Brand", [
      { slug: "brand/checklist", mode, ...(when ? { when } : {}) },
    ]);
  const brandSkill = skill({
    id: "s",
    slug: "brand/checklist",
    scope: "workspace",
    workspaceId: BRAND,
  });

  it("says Every turn only for what the turn honours", () => {
    const every = (over: object) =>
      skillReach({ ...brandSkill, scope: "pod", ...over }, []).how;
    expect(every({ metadata: { autoLoad: true } })).toBe("every-turn");
    expect(every({ slug: "system/core", alwaysOn: true })).toBe("every-turn");
    // The turn ignores `alwaysOn` on any other row.
    expect(every({ alwaysOn: true })).toBe("fits");
    // Too long to ever be sent every turn: it loads when it fits.
    expect(
      every({ metadata: { autoLoad: true }, body: "x".repeat(24_000) })
    ).toBe("fits");
  });

  it("else its space's declaration, with the space's when line", () => {
    expect(skillReach(brandSkill, [brandDeclares("always")])).toEqual({
      how: "every-turn",
      bySpace: true,
      when: null,
    });
    expect(
      skillReach(brandSkill, [brandDeclares("on-demand", "drafting a post")])
    ).toEqual({ how: "fits", bySpace: false, when: "drafting a post" });
    // Over the space's per-skill budget the turn demotes it.
    expect(
      skillReach({ ...brandSkill, body: "x".repeat(9_000) }, [
        brandDeclares("always"),
      ]).how
    ).toBe("fits");
  });

  it("reads only the skill's OWN space (wrong rule: any space that names the slug)", () => {
    const sales = space(SALES, "Sales", [
      { slug: "brand/checklist", mode: "always" },
    ]);
    expect(skillReach(brandSkill, [sales])).toEqual({
      how: "fits",
      bySpace: false,
      when: null,
    });
    // A pod-wide skill is never re-scoped by a space that lists it.
    expect(
      skillReach({ ...brandSkill, scope: "pod", workspaceId: null }, [sales])
    ).toEqual({ how: "fits", bySpace: false, when: null });
  });

  it("resolves a bare ref to the system/ row (the one expansion), never a suffix guess", () => {
    const sys = { ...brandSkill, slug: "system/brand/checklist" };
    expect(skillReach(sys, [brandDeclares("always")]).how).toBe("every-turn");
    const nested = { ...brandSkill, slug: "system/x/brand/checklist" };
    expect(skillReach(nested, [brandDeclares("always")]).how).toBe("fits");
  });

  it("drops a stored declaration that is not one (data, not trust)", () => {
    expect(
      declaredSkillRefs({
        onboarding: {
          skills: [
            { slug: "a", mode: "sometimes" },
            { mode: "always" },
            "x",
            { slug: "b", mode: "always", when: "  " },
          ],
        },
      })
    ).toEqual([{ slug: "b", mode: "always" }]);
    expect(declaredSkillRefs(null)).toEqual([]);
    expect(declaredSkillRefs({ onboarding: { skills: "nope" } })).toEqual([]);
  });
});

describe("knowhowSkillsOf — the instruction skills, never a rule or code", () => {
  const rows = [
    skill({ id: "plain", slug: "house/writing" }),
    skill({ id: "category-rule", category: "rule" }),
    skill({ id: "loop-rule", metadata: { rule: { intent: "x" } } }),
    skill({ id: "slug-rule", slug: "rules/ui-start" }),
    skill({ id: "code", kind: "code" }),
    skill({ id: "limited", agentTypes: ["research"] }),
    skill({ id: "off", approved: false }),
  ];

  it("keeps instructions that are not rules, in the read's order", () => {
    expect(knowhowSkillsOf(rows, []).map((r) => r.id)).toEqual([
      "plain",
      "limited",
      "off",
    ]);
  });

  it("carries what a row draws: on or off, the agents it is limited to", () => {
    const out = knowhowSkillsOf(rows, []);
    expect(out.find((r) => r.id === "off")?.on).toBe(false);
    expect(out.find((r) => r.id === "limited")?.agentTypes).toEqual([
      "research",
    ]);
    // An empty list is every agent, as null is.
    expect(
      knowhowSkillsOf([skill({ id: "e", agentTypes: [] })], [])[0]?.agentTypes
    ).toBeNull();
  });
});

describe("a rule's facts from its row", () => {
  it("reads draft, end date and the skill it joins", () => {
    expect(
      ruleFactsOf({
        rule: {
          draft: true,
          expiresAt: "2027-01-15T00:00:00.000Z",
          factSkillId: "fact-1",
        },
      })
    ).toEqual({
      draft: true,
      until: "2027-01-15T00:00:00.000Z",
      factSkillId: "fact-1",
    });
  });

  it("reads a field of the wrong type as absent, never as a value", () => {
    expect(
      ruleFactsOf({ rule: { draft: "yes", expiresAt: "soon", factSkillId: 4 } })
    ).toEqual({ draft: false, until: null, factSkillId: null });
    // A prose rule has no blob: nothing to mark.
    expect(ruleFactsOf({})).toEqual({
      draft: false,
      until: null,
      factSkillId: null,
    });
  });

  it("finds the rules that join a skill", () => {
    const rules = [
      { id: "a", factSkillId: "s1" },
      { id: "b", factSkillId: null },
      { id: "c", factSkillId: "s2" },
    ];
    expect(rulesUsingSkill(rules, "s1").map((r) => r.id)).toEqual(["a"]);
  });
});

describe("personalities", () => {
  const pod = [
    skill({ id: "writing", slug: "house/writing" }),
    skill({ id: "sys", slug: "system/synap/creative-director" }),
    skill({ id: "rule", slug: "rules/cite", category: "rule" }),
  ];

  it("splits what it names into skills and rules, and counts what is not on the pod", () => {
    const parts = personalityParts(
      {
        skills: [
          "house/writing",
          "synap/creative-director",
          "rules/cite",
          "gone",
        ],
      },
      pod
    );
    expect(parts.skills.map((s) => s.id)).toEqual(["writing", "sys"]);
    expect(parts.rules.map((s) => s.id)).toEqual(["rule"]);
    expect(parts.unknown).toEqual(["gone"]);
  });

  it("finds the personalities that load a skill, by its slug", () => {
    const people = [
      { id: "cto", skills: ["synap/creative-director"] },
      { id: "dev", skills: ["house/writing"] },
    ];
    expect(
      personalitiesLoading(people, {
        id: "sys",
        slug: "system/synap/creative-director",
        name: "Creative director",
      }).map((p) => p.id)
    ).toEqual(["cto"]);
    // A row with no slug is named by its id (a rule the rule loop wrote).
    expect(
      personalitiesLoading([{ id: "p", skills: ["r1"] }], {
        id: "r1",
        slug: null,
        name: "Never on Friday",
      })
    ).toHaveLength(1);
  });
});

describe("caps and doors", () => {
  it("caps a section and says there are more", () => {
    expect(capped([1, 2, 3, 4, 5], 4)).toEqual({
      shown: [1, 2, 3, 4],
      total: 5,
      more: true,
    });
    expect(capped([1], 4).more).toBe(false);
  });

  it("opens an admin's object at its Know-how home, a member's at the receiver", () => {
    expect(knowhowHref("admin", "skill", "s 1")).toBe("/knowhow/skills/s%201");
    expect(knowhowHref("admin", "rule", "r1")).toBe("/knowhow/rules/r1");
    expect(knowhowHref("member", "rule", "r1")).toBe("/open/skill/r1");
    expect(knowhowHref("member", "skill", "s1")).toBe("/open/skill/s1");
  });
});

describe("skillGroupsOf — the pod's overview, grouped by delivery", () => {
  const item = (
    id: string,
    over: Partial<OverviewItemLike> = {}
  ): OverviewItemLike => ({
    id,
    kind: "skill",
    name: id,
    slug: null,
    when: null,
    appliesIn: { kind: "everywhere" },
    delivery: "when-it-fits",
    everyTurnBecause: [],
    ...over,
  });

  it("groups by what the pod says; off, draft and ended are all Off; no rules", () => {
    const groups = skillGroupsOf(
      skillListRowsOf([
        item("every", { delivery: "every-turn" }),
        item("fits"),
        item("off", { delivery: "off" }),
        item("draft", { delivery: "draft" }),
        item("ended", { delivery: "ended" }),
        item("a-rule", { kind: "rule", delivery: "every-turn" }),
      ])
    );
    expect(groups.everyTurn.map((r) => r.id)).toEqual(["every"]);
    expect(groups.whenItFits.map((r) => r.id)).toEqual(["fits"]);
    expect(groups.off.map((r) => r.id)).toEqual(["off", "draft", "ended"]);
  });

  it("carries where it applies, its cause and its marks", () => {
    const [space, mine] = skillListRowsOf([
      item("s", {
        appliesIn: { kind: "space", workspaceId: "w1" },
        everyTurnBecause: [{ kind: "space", workspaceId: "w1" }],
        skipped: "no-room",
      }),
      item("m", {
        appliesIn: { kind: "person", userId: "u" },
        noTrigger: true,
      }),
    ]);
    expect(space).toMatchObject({
      where: "w1",
      skipped: "no-room",
      noTrigger: false,
      causes: [{ kind: "space", workspaceId: "w1" }],
    });
    expect(mine).toMatchObject({ where: "user", noTrigger: true });
  });
});
