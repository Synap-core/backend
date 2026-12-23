/** THROWAWAY PROOF (lane M1): the catalog's goal templates, started on backend#2488. */
import { describe, it, expect, vi } from "vitest";
process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
vi.setConfig({ testTimeout: 120_000 });
import { goalContentFromTemplate, isGoalTemplate } from "../goal-template.js";
import { goalTemplateProblems } from "../../../schemas/goal-template.js";
import { packagePlaybookDefinitionSchema } from "../../../schemas/playbook-definition.js";
import { measureSpecSchema } from "../../capabilities/measure-check.js";
// @ts-ignore the catalog, at the lane's ref
import { WORKSPACE_TEMPLATES } from "../../../../../../../synap-app/packages/workspace-templates/src/templates.js";

const catalog = WORKSPACE_TEMPLATES as any;
const CASES: Array<[string, string, Record<string, unknown>]> = [
  ["builder-workspace", "Create a landing page", { offer: "the bakery's box", outsiders: 4 }],
  ["builder-workspace", "Make a page convert better", { page: "the box page", unit: "orders per 100 visitors", source: "our analytics", today: 1, target: 3 }],
  ["builder-workspace", "Create an app", { app: "Bookings", who: "bakers" }],
  ["builder-workspace", "Ship a feature", { feature: "booking" }],
  ["research-base", "Gather a book's sources", { book: "Bread", questions: 12 }],
  ["research-base", "Decide a question", { question: "the oven" }],
];
describe("goal templates start on #2488", () => {
  it.each(CASES)("%s · %s", (slug, name, answers) => {
    const raw = catalog[slug].playbooks.find((p: any) => p.name === name);
    const pb = packagePlaybookDefinitionSchema.parse(raw) as any;
    expect(goalTemplateProblems(pb)).toEqual([]);
    expect(isGoalTemplate({ stages: pb.stages ?? [] } as never)).toBe(true);
    const goal = goalContentFromTemplate(pb, answers, "11111111-1111-4111-8111-111111111111");
    console.log("PROOF goal", name, JSON.stringify(goal));
    expect(JSON.stringify([goal.endState, goal.criteria!.map((c) => c.statement)])).not.toMatch(/[{}]\w*[{}]?(?=[^,\]"]*\})|\{\w+\}/);
    expect(goal.criteria!.map((c) => c.key)).toEqual(raw.criteria.map((c: any) => c.key));
    for (const c of goal.criteria!) {
      if (c.check.capability !== "measure.check") continue;
      const m = measureSpecSchema.parse(c.check.params);
      expect(m.params?.trackId).toBe("11111111-1111-4111-8111-111111111111");
      if (name === "Gather a book's sources") expect(m.threshold).toBe(12);
    }
    expect(() => goalContentFromTemplate(pb, {}, "t")).toThrow(/needs an answer/);
  });
});
