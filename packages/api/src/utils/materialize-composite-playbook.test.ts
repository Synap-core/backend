/**
 * `create_playbook` — the process composite op, end to end through every
 * seam it touches EXCEPT the database:
 *
 *   validate (capture-plan) → govern (capture-graph-policy, strictest member)
 *   → materialize (per-op resilient, fail-closed when unwired) → executor
 *   caller (`buildRuleLoopCallers().playbookCaller` → `playbooks.create`,
 *   membership-floored, deciding the status) → receipt (`byOp`) → review.
 *
 * Rows chosen where naive implementations DISAGREE: an op that asks for
 * `active` with no person's approval (must land draft); a person's approval
 * with no status (active) or with `draft` (stays draft); a batch with an
 * entity beside a failing playbook (the entity must survive); an unwired
 * caller (must refuse BEFORE the entity is written); a pod-wide batch (no
 * workspace — a process lives in a space).
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  create: vi.fn(),
  membership: { role: "owner" } as null | { role: string },
}));

vi.mock("../routers/playbooks.js", () => ({
  playbooksRouter: {
    createCaller: () => ({ create: h.create }),
  },
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getWorkspaceMembership: async () => h.membership };
});

import {
  isCompositeProposalData,
  type CompositeProposalOperation,
} from "@synap-core/types/proposals";
import {
  materializeCompositeGraph,
  type PlaybookCreateCaller,
} from "./materialize-composite.js";
import { buildRuleLoopCallers } from "./rule-loop-callers.js";
import { captureGraphEventKeys } from "../services/capture-agent/capture-graph-policy.js";
import { validatePlanOperations } from "../services/capture-agent/capture-plan.js";
import { buildMaterializedRecord } from "../services/proposals/stamp-materialized.js";
import { buildProposalGraph } from "../routers/proposals/display.js";
import { buildDraftProcessOp } from "../services/capture-agent/draft-process.js";
import {
  ACTIVATORS_NEED_SUBJECT_MESSAGE,
  foldProcessIntoSubjectProfile,
} from "../schemas/playbook-process.js";

const draft = buildDraftProcessOp({
  profileSlug: "track",
  statusProperty: "track-status",
});
const op = { op: "create_playbook" as const, ...draft };

beforeEach(() => {
  h.create.mockReset();
  h.membership = { role: "owner" };
});

describe("create_playbook — the op", () => {
  it("is a recognised composite, validates, and governs as playbook.create", () => {
    expect(isCompositeProposalData({ operations: [op] } as never)).toBe(true);
    expect(validatePlanOperations([op])).toEqual([]);
    expect(captureGraphEventKeys([op])).toEqual([
      { subjectType: "playbook", action: "create" },
    ]);
  });

  it("refuses a process with no kind, or a status that is not draft/active", () => {
    const bad = [
      { ...op, subjectProfile: { profileSlug: "" } },
      { ...op, ref: "pb2", status: "paused" },
    ] as unknown as CompositeProposalOperation[];
    expect(
      validatePlanOperations([
        { ...op, status: "active" } as unknown as CompositeProposalOperation,
      ])
    ).toEqual([]);
    const problems = validatePlanOperations(bad);
    expect(problems.map((p) => p.opIndex)).toEqual([0, 1]);
  });

  it("refuses a draft filed without a space AT PROPOSE TIME (not a materialize throw)", () => {
    const problems = validatePlanOperations([op], { workspaceId: null });
    expect(problems).toHaveLength(1);
    expect(problems[0]!.message).toMatch(/needs a space/);
    expect(validatePlanOperations([op], { workspaceId: "ws-1" })).toEqual([]);
  });

  it("draft builder: minimal goal, the kind and its lifecycle property", () => {
    expect(draft).toMatchObject({
      ref: "draft_process",
      status: "draft",
      subjectProfile: { profileSlug: "track", statusProperty: "track-status" },
    });
    expect(draft.goalTemplate.length).toBeGreaterThan(0);
  });
});

describe("create_playbook — materializer pass", () => {
  const entityCaller = { create: vi.fn() };
  const relationCaller = { create: vi.fn() };

  it("hands the asked status to the door and records what it wrote", async () => {
    const playbookCaller: PlaybookCreateCaller = {
      create: vi.fn().mockResolvedValue({ id: "pb-1", status: "draft" }),
    };
    const result = await materializeCompositeGraph(
      [{ ...op, status: "active" } as unknown as CompositeProposalOperation],
      entityCaller,
      relationCaller,
      undefined,
      { playbookCaller }
    );
    expect(playbookCaller.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "active",
        subjectProfile: {
          profileSlug: "track",
          statusProperty: "track-status",
        },
      })
    );
    expect(result.playbooks).toEqual([
      { ref: "draft_process", opIndex: 0, playbookId: "pb-1", status: "draft" },
    ]);
    expect(result.refToRealId.draft_process).toBe("pb-1");
    // The receipt names it, so an undo of ONE item can find it.
    expect(buildMaterializedRecord(result).byOp?.draft_process).toEqual({
      op: "create_playbook",
      playbookId: "pb-1",
    });
  });

  it("FAILS CLOSED when no playbookCaller is wired — before any write", async () => {
    const ec = { create: vi.fn().mockResolvedValue({ entity: { id: "e1" } }) };
    await expect(
      materializeCompositeGraph(
        [{ op: "create_entity", profileSlug: "track", title: "Strobe" }, op],
        ec,
        relationCaller,
        undefined,
        {}
      )
    ).rejects.toThrow(/create_playbook/);
    expect(ec.create).not.toHaveBeenCalled();
  });

  it("a failing draft never discards the entity captured beside it", async () => {
    const ec = {
      create: vi.fn().mockResolvedValue({ entity: { id: "e1" }, id: "e1" }),
    };
    const playbookCaller: PlaybookCreateCaller = {
      create: vi.fn().mockRejectedValue(new Error("name taken")),
    };
    const result = await materializeCompositeGraph(
      [{ op: "create_entity", profileSlug: "track", title: "Strobe" }, op],
      ec,
      relationCaller,
      undefined,
      { playbookCaller }
    );
    expect(ec.create).toHaveBeenCalledTimes(1);
    expect(result.playbooks).toEqual([]);
  });
});

describe("create_playbook — executor caller (playbooks.create door)", () => {
  const ctx = {
    database: {} as never,
    userId: "user-1",
    workspaceId: "ws-1",
    auditSource: "test",
    skillAuthor: { agentUserId: null, personApproved: false },
  };

  it("routes through playbooks.create; with no person's approval it is a draft", async () => {
    h.create.mockResolvedValue({
      status: "created",
      playbook: { id: "pb-9" },
    });
    const { playbookCaller } = buildRuleLoopCallers(ctx);
    const out = await playbookCaller.create({
      name: draft.name,
      goalTemplate: draft.goalTemplate,
      subjectProfile: draft.subjectProfile,
      status: "active",
    });
    expect(out).toEqual({ id: "pb-9", status: "draft" });
    expect(h.create).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "draft",
        subjectProfile: draft.subjectProfile,
      })
    );
  });

  it("a person's approval makes it active, unless the op keeps it a draft", async () => {
    h.create.mockResolvedValue({
      status: "created",
      playbook: { id: "pb-9" },
    });
    const approved = buildRuleLoopCallers({
      ...ctx,
      skillAuthor: { agentUserId: "agent-1", personApproved: true },
    });
    const base = {
      name: draft.name,
      goalTemplate: draft.goalTemplate,
      subjectProfile: draft.subjectProfile,
    };
    expect(await approved.playbookCaller.create(base)).toEqual({
      id: "pb-9",
      status: "active",
    });
    expect(h.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "active" })
    );
    expect(
      await approved.playbookCaller.create({ ...base, status: "draft" })
    ).toEqual({ id: "pb-9", status: "draft" });
    expect(h.create).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "draft" })
    );
  });

  it("refuses a pod-wide draft, a non-member and who only reads there, and never reports a proposal as created", async () => {
    await expect(
      buildRuleLoopCallers({ ...ctx, workspaceId: null }).playbookCaller.create(
        { ...draft, status: "draft" }
      )
    ).rejects.toThrow(/workspace/);
    h.membership = null;
    await expect(
      buildRuleLoopCallers(ctx).playbookCaller.create({
        ...draft,
        status: "draft",
      })
    ).rejects.toThrow(/access/);
    h.membership = { role: "viewer" };
    await expect(
      buildRuleLoopCallers(ctx).playbookCaller.create({
        ...draft,
        status: "draft",
      })
    ).rejects.toThrow(/only read in a space/);
    h.membership = { role: "owner" };
    h.create.mockResolvedValue({ status: "proposed", playbook: null });
    await expect(
      buildRuleLoopCallers(ctx).playbookCaller.create({
        ...draft,
        status: "draft",
      })
    ).rejects.toThrow(/did not apply/);
  });
});

describe("create_playbook — review render", () => {
  it("renders (the unrendered-op guard would otherwise refuse the proposal)", () => {
    const graph = buildProposalGraph({ operations: [op] } as never);
    expect(graph.playbooks).toEqual([
      expect.objectContaining({
        ref: "draft_process",
        subjectProfileSlug: "track",
        statusProperty: "track-status",
        bornStatus: "draft",
      }),
    ]);
  });
});

/**
 * The plan lane carries the playbook door's WHOLE body (stages, outputs,
 * activators, criteria...), not a cut-down copy, and takes a playbook on no
 * subject when a schedule starts it (a collector), refusing it otherwise with
 * the activator door's own words. Rows where a cut-down lane DISAGREES: a
 * staged process whose stages must reach `playbooks.create`; a collector with
 * no `subjectProfile` at all; a bad stage refused at propose time.
 */
describe("create_playbook — the whole definition rides the op", () => {
  const stages = [
    { key: "collect", name: "Collect", category: "started" },
    {
      key: "review",
      name: "Review",
      category: "started",
      gate: { kind: "human" },
    },
  ];
  const expectedOutputs = [{ kind: "document", label: "Digest" }];
  const schedule = {
    on: "schedule",
    cron: "0 7 * * 1-5",
    timezone: "Europe/Paris",
  };
  const staged = { ...op, stages, expectedOutputs, criteria: [] };
  const collector = {
    op: "create_playbook" as const,
    ref: "digest",
    name: "Morning digest",
    goalTemplate: "Collect what changed overnight",
    activators: [schedule],
    expectedOutputs,
    tools: ["web_search"],
  };

  it("validates a staged process and a collector on a schedule", () => {
    expect(
      validatePlanOperations([staged, collector] as never, {
        workspaceId: "ws-1",
      })
    ).toEqual([]);
  });

  it("takes a playbook on no subject a person starts, and refuses an event start in the door's words", () => {
    const byHand = { ...collector, ref: "by-hand", activators: undefined };
    expect(
      validatePlanOperations([byHand] as never, { workspaceId: "ws-1" })
    ).toEqual([]);
    const onEvent = {
      ...collector,
      activators: [schedule, { on: "enters_status", status: "Idea" }],
    };
    const problems = validatePlanOperations([onEvent] as never, {
      workspaceId: "ws-1",
    });
    expect(problems.map((p) => p.message)).toEqual([
      ACTIVATORS_NEED_SUBJECT_MESSAGE,
    ]);
    // The create door refuses the same playbook with the same words.
    expect(() =>
      foldProcessIntoSubjectProfile({ activators: onEvent.activators })
    ).toThrow(ACTIVATORS_NEED_SUBJECT_MESSAGE);
  });

  it("refuses a bad stage at propose time with the door's own schema", () => {
    const problems = validatePlanOperations(
      [{ ...staged, stages: [{ key: "x", name: "X" }] }] as never,
      { workspaceId: "ws-1" }
    );
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((p) => p.opIndex === 0)).toBe(true);
    expect(problems.map((p) => p.message).join("\n")).toMatch(
      /stages\.0\.category/
    );
  });

  it("hands every definition field to the door, and no subject when none is named", async () => {
    const playbookCaller: PlaybookCreateCaller = {
      create: vi.fn().mockResolvedValue({ id: "pb-1", status: "draft" }),
    };
    await materializeCompositeGraph(
      [staged, { ...collector, workspaceId: "ws-2" }] as never,
      { create: vi.fn() },
      { create: vi.fn() },
      undefined,
      { playbookCaller }
    );
    const [first, second] = vi
      .mocked(playbookCaller.create)
      .mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(first).toMatchObject({ stages, expectedOutputs, criteria: [] });
    expect(second).toMatchObject({
      activators: [schedule],
      expectedOutputs,
      tools: ["web_search"],
      workspaceId: "ws-2",
    });
    expect(second).not.toHaveProperty("subjectProfile");
    expect(second).not.toHaveProperty("ref");
  });

  it("the executor caller passes the body to playbooks.create, minus the plan's keys", async () => {
    h.create.mockResolvedValue({ status: "created", playbook: { id: "pb-9" } });
    const { playbookCaller } = buildRuleLoopCallers({
      database: {} as never,
      userId: "user-1",
      workspaceId: "ws-1",
      auditSource: "test",
      skillAuthor: { agentUserId: null, personApproved: true },
    });
    await playbookCaller.create({
      ...collector,
      workspaceId: "ws-1",
    } as never);
    const body = h.create.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(body).toMatchObject({
      name: "Morning digest",
      activators: [schedule],
      expectedOutputs,
      tools: ["web_search"],
      status: "active",
    });
    expect(body).not.toHaveProperty("ref");
    expect(body).not.toHaveProperty("op");
    expect(body).not.toHaveProperty("workspaceId");
  });
});
