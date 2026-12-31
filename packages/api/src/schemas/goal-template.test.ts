/** What a package playbook declaring `metadata.goal` must hold. */
import { describe, expect, it } from "vitest";
import { packagePlaybookDefinitionSchema } from "./playbook-definition.js";

const human = (key: string) => ({
  key,
  statement: `Check ${key}`,
  check: { kind: "human" },
});
const counted = {
  key: "posts-out",
  statement: "{pieces} posts are published",
  check: {
    kind: "capability",
    capability: "measure.check",
    params: {
      op: "lifecycle.board",
      params: { profileSlug: "post", column: "published" },
      threshold: 1,
    },
  },
};
const base = {
  name: "Campaign",
  goalTemplate: "It ran.",
  scope: "project",
  params: [{ name: "pieces", type: "number", required: true }],
  criteria: [human("aim"), counted],
  metadata: {
    goal: {
      workKind: "project",
      subProject: { name: "{project}: campaign", uses: ["brand-library"] },
      movedBy: { aim: ["Run a campaign"] },
      thresholds: { "posts-out": "pieces" },
    },
  },
};
const problems = (over: object) => {
  const r = packagePlaybookDefinitionSchema.safeParse({ ...base, ...over });
  return r.success ? [] : r.error.issues.map((i) => i.path.join("."));
};
const goal = (over: object) => ({
  metadata: { goal: { ...base.metadata.goal, ...over } },
});

describe("a goal template in a package", () => {
  it("is accepted whole, and a playbook with no metadata.goal is not judged", () => {
    expect(problems({})).toEqual([]);
    expect(
      problems({ metadata: {}, criteria: [human("only")], scope: "session" })
    ).toEqual([]);
  });

  it("refuses fewer than 2 and more than 5 checks", () => {
    expect(
      problems({ criteria: [counted], ...goal({ movedBy: undefined }) })
    ).toEqual(["criteria"]);
    expect(
      problems({
        criteria: [counted, human("aim"), ..."bcde".split("").map(human)],
      })
    ).toEqual(["criteria"]);
  });

  it("refuses stages and a session scope", () => {
    expect(
      problems({ stages: [{ key: "a", name: "A", category: "planned" }] })
    ).toEqual(["stages"]);
    expect(problems({ scope: "session" })).toEqual(["scope"]);
  });

  it("refuses a movedBy or a threshold that names nothing", () => {
    expect(problems(goal({ movedBy: { nope: ["X"] } }))).toEqual([
      "metadata.goal.movedBy.nope",
    ]);
    expect(problems(goal({ thresholds: { aim: "pieces" } }))).toEqual([
      "metadata.goal.thresholds.aim",
    ]);
    // The number comes from the person: an optional param could leave it out.
    expect(problems({ params: [{ name: "pieces", type: "number" }] })).toEqual([
      "metadata.goal.thresholds.posts-out",
    ]);
  });

  it("a key a newer catalog adds never breaks this pod's install", () => {
    expect(problems(goal({ somethingNew: { a: 1 } }))).toEqual([]);
  });

  it("refuses a metadata.goal it cannot read, naming where", () => {
    expect(problems(goal({ thresholds: "pieces" }))).toEqual([
      "metadata.goal.thresholds",
    ]);
  });

  it("refuses a placeholder nothing fills, wherever a start writes answers", () => {
    expect(
      problems({
        goalTemplate: "{offer} is live",
        criteria: [
          { ...human("aim"), statement: "See {{trigger.title}}" },
          {
            ...counted,
            check: {
              ...counted.check,
              params: {
                ...counted.check.params,
                params: { profileSlug: "{kind}" },
              },
            },
          },
        ],
      })
    ).toEqual([
      "goalTemplate",
      "criteria.0.statement",
      "criteria.1.check.params.params.profileSlug",
    ]);
    const r = packagePlaybookDefinitionSchema.safeParse({
      ...base,
      goalTemplate: "{offer} is live",
    });
    expect(r.error!.issues[0]!.message).toMatch(/\{offer\}.*pieces/);
  });

  it("refuses a check that is not known to only read", () => {
    const writes = {
      key: "aim",
      statement: "It was written",
      check: { kind: "capability", capability: "entity.update" },
    };
    expect(problems({ criteria: [writes, counted] })).toEqual([
      "criteria.0.check.capability",
    ]);
  });

  it("refuses a goal longer than an end state may be", () => {
    expect(problems({ goalTemplate: "x".repeat(2001) })).toEqual([
      "goalTemplate",
    ]);
    expect(problems({ goalTemplate: "x".repeat(2000) })).toEqual([]);
  });

  describe("a filter's value as a param", () => {
    const filtered = (value: unknown) => ({
      criteria: [
        human("aim"),
        {
          ...counted,
          check: {
            ...counted.check,
            params: {
              ...counted.check.params,
              filters: [{ field: "title", operator: "equals", value }],
            },
          },
        },
      ],
    });
    const at = "criteria.1.check.params.filters.0.value";

    it("is accepted when it names a declared param, and a literal still is", () => {
      expect(problems(filtered({ param: "pieces" }))).toEqual([]);
      expect(problems(filtered("Run"))).toEqual([]);
    });

    it("is refused when the param is not declared", () => {
      expect(problems(filtered({ param: "practice" }))).toContain(at);
    });
  });

  describe("windowDays as a param", () => {
    const windowed = (
      windowDays: unknown,
      params: Array<Record<string, unknown>> = base.params
    ) => ({
      params,
      criteria: [
        human("aim"),
        {
          ...counted,
          check: {
            ...counted.check,
            params: {
              ...counted.check.params,
              params: { profileSlug: "post", windowDays },
            },
          },
        },
      ],
    });
    const days: Record<string, unknown> = {
      name: "days",
      type: "number",
      default: 30,
    };

    it("is accepted when it names a declared number param, and a literal still is", () => {
      expect(
        problems(windowed({ param: "days" }, [...base.params, days]))
      ).toEqual([]);
      expect(problems(windowed(30))).toEqual([]);
    });

    it("is the only value of a check's params that may name a param", () => {
      const r = problems({
        criteria: [
          human("aim"),
          {
            ...counted,
            check: {
              ...counted.check,
              params: {
                ...counted.check.params,
                params: { profileSlug: { param: "days" } },
              },
            },
          },
        ],
      });
      expect(r).toContain("criteria.1.check.params.params.profileSlug");
    });

    it("is refused when the param is not declared, is not a number, or has a default out of range", () => {
      const at = "criteria.1.check.params.params.windowDays";
      expect(problems(windowed({ param: "days" }))).toContain(at);
      expect(
        problems(
          windowed({ param: "days" }, [
            ...base.params,
            { name: "days", type: "text" },
          ])
        )
      ).toContain(at);
      expect(
        problems(
          windowed({ param: "days" }, [
            ...base.params,
            { ...days, default: 5000 },
          ])
        )
      ).toContain(at);
    });
  });
  describe("a period or a reduce as a param", () => {
    const per = {
      name: "per",
      type: "choice",
      options: ["week", "month", "year"],
      default: "month",
    };
    const choosing = (
      measure: Record<string, unknown>,
      params: Array<Record<string, unknown>> = [...base.params, per]
    ) => ({
      params,
      criteria: [
        human("aim"),
        {
          ...counted,
          check: {
            ...counted.check,
            params: { ...counted.check.params, ...measure },
          },
        },
      ],
    });

    it("is accepted when it names a declared choice param whose options the check takes, and a literal still is", () => {
      expect(problems(choosing({ period: { param: "per" } }))).toEqual([]);
      expect(problems(choosing({ period: "quarter" }))).toEqual([]);
      expect(
        problems({
          ...choosing({
            op: "lifecycle.throughput",
            params: { profileSlug: "post", bucket: "week", count: 4 },
            reduce: { param: "how" },
          }),
          params: [
            ...base.params,
            { name: "how", type: "choice", options: ["sum", "min"] },
          ],
        })
      ).toEqual([]);
    });

    it("is refused when the param is not declared, not a choice, or offers a value the check does not take", () => {
      const at = "criteria.1.check.params.period";
      expect(
        problems(choosing({ period: { param: "per" } }, base.params))
      ).toContain(at);
      expect(
        problems(
          choosing({ period: { param: "per" } }, [
            ...base.params,
            { name: "per", type: "text" },
          ])
        )
      ).toContain(at);
      expect(
        problems(
          choosing({ period: { param: "per" } }, [
            ...base.params,
            { ...per, options: ["month", "fortnight"] },
          ])
        )
      ).toContain(at);
    });

    it("is refused in a playbook that is no goal template: nothing would fill it", () => {
      const r = packagePlaybookDefinitionSchema.safeParse({
        ...base,
        ...choosing({ period: { param: "per" } }),
        metadata: {},
        scope: undefined,
      });
      expect(
        r.success ? [] : r.error.issues.map((i) => i.path.join("."))
      ).toContain("criteria.1.check.params.period");
    });
  });
});
