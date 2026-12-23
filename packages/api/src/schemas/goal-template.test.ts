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

  it("refuses stages, a session scope and a misspelled key", () => {
    expect(
      problems({ stages: [{ key: "a", name: "A", category: "planned" }] })
    ).toEqual(["stages"]);
    expect(problems({ scope: "session" })).toEqual(["scope"]);
    expect(problems(goal({ moveBy: {} }))).toEqual(["metadata.goal"]);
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
});
