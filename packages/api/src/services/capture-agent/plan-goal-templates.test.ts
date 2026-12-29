/**
 * A plan's goal step that names a template carries the template's own text
 * when it is filed. REAL: the copy (`goalContentFromTemplate`), the params
 * check, the origin. STUBBED: the template read, whose floor is
 * `loadTrackMethod`'s own (the playbooks VisibilityRule).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ template: {} as Record<string, unknown> }));

vi.mock("../tracks/tracks-service.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  loadTrackMethod: async () => h.template,
}));

import type { CompositeProposalOperation } from "@synap-core/types/proposals";
import { readGoalOrigin } from "../tracks/goal-template.js";
import { fillPlanGoalTemplates } from "./plan-goal-templates.js";

const TEMPLATE = "99999999-2222-4333-8444-555555555555";
const step = (extra: Record<string, unknown>) =>
  ({
    op: "create_track",
    ref: "g",
    projectRef: "p",
    name: "",
    ...extra,
  }) as unknown as Extract<CompositeProposalOperation, { op: "create_track" }>;
const fill = async (op: CompositeProposalOperation) => {
  await fillPlanGoalTemplates([op], { userId: "u", isHubProtocol: true });
  return op;
};

beforeEach(() => {
  h.template = {
    id: TEMPLATE,
    name: "Sign the first clients",
    version: 4,
    scope: "project",
    stages: [],
    goalTemplate: "{clients} clients have signed.",
    params: [
      {
        name: "clients",
        type: "number",
        label: "How many clients?",
        required: true,
      },
    ],
    criteria: [
      {
        key: "deals-won",
        statement: "{clients} deals of this project are won.",
        check: { kind: "human" },
      },
      {
        key: "reasons",
        statement: "Each client's reason is recorded.",
        check: { kind: "human" },
      },
    ],
    metadata: { goal: { workKind: "project" } },
  };
});

describe("fillPlanGoalTemplates", () => {
  it("copies the end state and checks with the answers in, and pins the template", async () => {
    const op = await fill(
      step({ playbookId: TEMPLATE, params: { clients: 3 } })
    );
    expect(op).toMatchObject({
      name: "Sign the first clients",
      endState: "3 clients have signed.",
      workKind: "project",
      params: { clients: 3 },
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      criteria: [
        { key: "deals-won", statement: "3 deals of this project are won." },
        { key: "reasons" },
      ],
    });
    const origin = readGoalOrigin((op as { goalOrigin?: unknown }).goalOrigin);
    expect(origin).toMatchObject({ playbookId: TEMPLATE, version: 4 });
  });

  it("what the caller says wins over the template", async () => {
    const op = await fill(
      step({
        name: "My first walkers",
        playbookId: TEMPLATE,
        params: { clients: 3 },
        endState: "Three dogs, every weekday.",
      })
    );
    expect(op).toMatchObject({
      name: "My first walkers",
      endState: "Three dogs, every weekday.",
    });
  });

  it("refuses at filing: a missing answer, a template with its own home, a staged method", async () => {
    await expect(fill(step({ playbookId: TEMPLATE }))).rejects.toThrow(
      /clients/
    );
    const start = () =>
      fill(step({ playbookId: TEMPLATE, params: { clients: 3 } }));
    h.template.metadata = {
      goal: { subProject: { name: "Page: {clients}" } },
    };
    await expect(start()).rejects.toThrow(/start_track/);
    h.template.stages = [{ key: "a", name: "A" }];
    await expect(start()).rejects.toThrow(/not a goal template/);
  });

  it("leaves a goal written by hand alone, and refuses answers to no template", async () => {
    const op = await fill(step({ name: "By hand" }));
    expect(op).not.toHaveProperty("id");
    expect(op).not.toHaveProperty("goalOrigin");
    await expect(
      fill(step({ name: "By hand", params: { clients: 3 } }))
    ).rejects.toThrow(/playbookId/);
  });
});
