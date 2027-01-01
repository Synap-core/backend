/**
 * STAGE → SUBJECT STATUS (the forward half): advancing into a stage that
 * declares `subjectStatus` writes it onto the run's subject through the
 * GOVERNED entity door (`entities.update`), attributed to the agent that drove
 * the advance. Driven against the real `writeStageSubjectStatus`, with the
 * entity door replaced by a recorder — the door's governance has its own suites;
 * what is pinned here is WHAT reaches it, and every skip (incl. the loop guard).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  proc: null as null | {
    stages: Array<Record<string, unknown>>;
    profileSlug?: string | null;
    statusProperty: string | null;
    humanOnlyStatuses: string[];
  },
  entity: null as null | {
    properties: Record<string, unknown>;
    workspaceId: string;
  },
  update: vi.fn(
    async (_input: Record<string, unknown>) =>
      ({ status: "updated" }) as Record<string, unknown>
  ),
  ctx: [] as Array<Record<string, unknown>>,
  // The status door. Default: the kind declares no lifecycle → the legacy
  // governed entity-update path below runs (what the cases above pin).
  move: vi.fn(
    async (_input: Record<string, unknown>) =>
      ({ status: "refused", code: "NO_LIFECYCLE", reason: "none" }) as Record<
        string,
        unknown
      >
  ),
  // Where a move would read the thing's CURRENT value (the birth's
  // never-backwards check). Default: no declared lifecycle.
  /** The focus_sessions row `stagesApprovedBySettledSlots` reads. */
  sessionRow: null as null | Record<string, unknown>,
  target: vi.fn(
    async (_db: unknown, _input: Record<string, unknown>) =>
      ({ ok: false, code: "NO_LIFECYCLE", reason: "none" }) as Record<
        string,
        unknown
      >
  ),
}));

vi.mock("../../lifecycle/move-status.js", () => ({ moveStatus: h.move }));
// The ONE kind-or-role reader (shared with the activators). Default: a kind.
const subjectProfile = vi.hoisted(() => ({
  read: vi.fn(async (_slug: string, _ws: string | null) => ({
    profileKind: "kind" as "kind" | "role",
    lifecycleProperty: null as string | null,
  })),
}));
vi.mock("../../playbooks/playbook-activators.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readSubjectProfile: subjectProfile.read,
}));

vi.mock("@synap/jobs/utils/session-process.js", () => ({
  loadSessionProcess: async () => h.proc,
}));
// The orchestrator hold (D-O1) is its own rule with its own suite
// (`start-orchestrator.pglite.test.ts`); nothing here is orchestrated.
vi.mock("@synap/jobs/utils/orchestrator-hold.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  orchestratorHolding: async () => null,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () =>
              table === actual.focusSessions
                ? h.sessionRow
                  ? [h.sessionRow]
                  : []
                : h.entity
                  ? [h.entity]
                  : [],
          }),
        }),
      }),
    },
    getWorkspaceMembership: async () => ({ role: "owner" }),
    resolveStatusMoveTarget: h.target,
  };
});
vi.mock("../../../routers/entities.js", () => ({
  entitiesRouter: {
    createCaller: (ctx: Record<string, unknown>) => {
      h.ctx.push(ctx);
      return { update: h.update };
    },
  },
}));

import {
  subjectMoveHold,
  stagesApprovedBySettledSlots,
  statusesAheadOfStage,
  writeBirthStageSubjectStatus,
  writeGatePassStatuses,
  writeStageReachedStatus,
  writeStageSubjectStatus,
} from "../stage-subject-status.js";

const SESSION = {
  id: "sess-1",
  playbookId: "pb-1",
  subjectEntityId: "post-1",
  workspaceId: "ws-1",
};
const STAGES = [
  { key: "idea", name: "Idea" },
  { key: "draft", name: "Draft", subjectStatus: "drafting" },
  { key: "publish", name: "Publish", subjectStatus: "published" },
];

beforeEach(() => {
  h.proc = {
    stages: STAGES,
    profileSlug: "post",
    statusProperty: "post-status",
    humanOnlyStatuses: [],
  } as typeof h.proc;
  subjectProfile.read.mockClear();
  subjectProfile.read.mockResolvedValue({
    profileKind: "kind",
    lifecycleProperty: null,
  });
  h.entity = { properties: { "post-status": "idea" }, workspaceId: "ws-1" };
  h.update.mockClear();
  h.update.mockResolvedValue({ status: "updated" });
  h.ctx.length = 0;
  h.move.mockClear();
  h.move.mockResolvedValue({
    status: "refused",
    code: "NO_LIFECYCLE",
    reason: "none",
  });
  h.sessionRow = null;
  h.target.mockClear();
  h.target.mockResolvedValue({
    ok: false,
    code: "NO_LIFECYCLE",
    reason: "none",
  });
});

describe("writeStageSubjectStatus — the status door (work model L2)", () => {
  it("when statusProperty IS the declared lifecycle, it MOVES through moveStatus, never entities.update", async () => {
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out).toEqual({
      status: "written",
      property: "post-status",
      value: "drafting",
      via: "status_door",
    });
    expect(h.update).not.toHaveBeenCalled();
    expect(h.move.mock.calls[0]![0]).toMatchObject({
      entityId: "post-1",
      property: "post-status",
      to: "drafting",
      sessionId: "sess-1",
      actor: { kind: "agent", agentUserId: "agent-1", userId: "owner-1" },
    });
  });

  it("hands the door the stage's own hold, used only if the move pauses (W4)", async () => {
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(h.move.mock.calls[0]![0]).toMatchObject({
      pauseHold: { on: "thing", ref: "stage:draft" },
    });
  });

  it("a proposed move is success; a playbook human-only status still forces a proposal", async () => {
    h.proc!.humanOnlyStatuses = ["published"];
    h.move.mockResolvedValue({
      status: "proposed",
      proposalId: "p-1",
      proposalType: "entity.transition",
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "publish",
      userId: "owner-1",
    });
    expect(out).toMatchObject({ status: "proposed", proposalId: "p-1" });
    expect(h.move.mock.calls[0]![0]).toMatchObject({ forcePropose: true });
  });

  it("a stale subject is a failed write, never an overwrite", async () => {
    h.move.mockResolvedValue({
      status: "conflict",
      expectedFrom: "idea",
      actual: "published",
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out.status).toBe("failed");
    expect(h.update).not.toHaveBeenCalled();
  });

  it("a kind that DECLARES another lifecycle refuses the second ladder — never a plain write (arch F2)", async () => {
    h.move.mockResolvedValue({
      status: "refused",
      code: "NOT_THE_LIFECYCLE",
      reason: '"post-status" is not the lifecycle of post ("status" is)',
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out.status).toBe("failed");
    expect((out as { reason: string }).reason).toMatch(
      /point its statusProperty at the declared lifecycle/
    );
    expect(h.update).not.toHaveBeenCalled();
  });
});

describe("writeStageSubjectStatus", () => {
  it("writes the stage's subjectStatus through entities.update, as the driving agent, in the session", async () => {
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out).toEqual({
      status: "written",
      property: "post-status",
      value: "drafting",
    });
    expect(h.update).toHaveBeenCalledTimes(1);
    expect(h.update.mock.calls[0]![0]).toMatchObject({
      id: "post-1",
      properties: { "post-status": "drafting" },
      agentUserId: "agent-1",
      source: "agent",
    });
    expect(h.ctx[0]).toMatchObject({ userId: "owner-1", sessionId: "sess-1" });
  });

  it("a PROPOSED write is success, reported with its proposal", async () => {
    h.update.mockResolvedValueOnce({
      status: "proposed",
      proposalId: "prop-9",
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "publish",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out).toEqual({
      status: "proposed",
      property: "post-status",
      value: "published",
      proposalId: "prop-9",
    });
  });

  it("LOOP GUARD: the subject already holds the value → nothing is written", async () => {
    h.entity = {
      properties: { "post-status": "drafting" },
      workspaceId: "ws-1",
    };
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
    });
    expect(out).toEqual({ status: "skipped", reason: "already_set" });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("a human-only status is always proposed (forcePropose)", async () => {
    h.proc!.humanOnlyStatuses = ["published"];
    await writeStageSubjectStatus({
      session: SESSION,
      toStage: "publish",
      userId: "owner-1",
    });
    expect(h.update.mock.calls[0]![0]).toMatchObject({
      forcePropose: true,
      source: "user",
    });
  });

  it("skips — no subject, no statusProperty, a stage with no subjectStatus", async () => {
    expect(
      await writeStageSubjectStatus({
        session: { ...SESSION, subjectEntityId: null },
        toStage: "draft",
        userId: "u",
      })
    ).toEqual({ status: "skipped", reason: "no_subject" });
    expect(
      await writeStageSubjectStatus({
        session: SESSION,
        toStage: "idea",
        userId: "u",
      })
    ).toEqual({ status: "skipped", reason: "stage_has_no_subject_status" });
    h.proc!.statusProperty = null;
    expect(
      await writeStageSubjectStatus({
        session: SESSION,
        toStage: "draft",
        userId: "u",
      })
    ).toEqual({ status: "skipped", reason: "no_status_property" });
    expect(h.update).not.toHaveBeenCalled();
  });
});

/**
 * R1 — a ROLE subject (`subjectProfile.profileSlug` is a role-profile). The
 * status lives on the role's FACET: the stage moves it through the status door
 * naming the role, and NEVER falls back to writing the parent entity's JSONB —
 * the defect this pins: a `lead` process wrote `leadStage` onto the person's
 * properties (a status no reader looks at) and reported `written`.
 */
describe("writeStageSubjectStatus — a ROLE subject (R1)", () => {
  const LEAD_STAGES = [
    { key: "research", name: "Research", subjectStatus: "prospect" },
    { key: "decide", name: "Decide", subjectStatus: "qualified" },
  ];
  beforeEach(() => {
    h.proc = {
      stages: LEAD_STAGES,
      profileSlug: "lead",
      statusProperty: "leadStage",
      humanOnlyStatuses: [],
    };
    // The parent is a person; a stale JSONB copy of the role's status must
    // not short-circuit the facet move.
    h.entity = { properties: { leadStage: "qualified" }, workspaceId: "ws-1" };
    subjectProfile.read.mockResolvedValue({
      profileKind: "role",
      lifecycleProperty: "leadStage",
    });
  });

  it("moves the FACET's status through moveStatus, naming the role — never entities.update", async () => {
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "decide",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out).toEqual({
      status: "written",
      property: "leadStage",
      value: "qualified",
      via: "status_door",
    });
    expect(subjectProfile.read).toHaveBeenCalledWith("lead", "ws-1");
    expect(h.move).toHaveBeenCalledTimes(1);
    expect(h.move.mock.calls[0]![0]).toMatchObject({
      entityId: "post-1",
      role: "lead",
      property: "leadStage",
      to: "qualified",
      workspaceId: "ws-1",
      actor: { kind: "agent", agentUserId: "agent-1", userId: "owner-1" },
    });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("a role with NO declared lifecycle is a FAILED write — never the parent's JSONB, never `written`", async () => {
    h.move.mockResolvedValue({
      status: "refused",
      code: "NO_LIFECYCLE",
      reason: '"lead" declares no lifecycle',
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "research",
      userId: "owner-1",
    });
    expect(out).toEqual({
      status: "failed",
      reason: '"lead" declares no lifecycle',
    });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("the role is not attached → failed, nothing written", async () => {
    h.move.mockResolvedValue({
      status: "refused",
      code: "ROLE_NOT_ATTACHED",
      reason: "no lead facet",
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "research",
      userId: "owner-1",
    });
    expect(out.status).toBe("failed");
    expect(h.move.mock.calls[0]![0]).toMatchObject({ role: "lead" });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("a proposed role move is success, with the playbook's human-only floor", async () => {
    h.proc!.humanOnlyStatuses = ["qualified"];
    h.move.mockResolvedValue({
      status: "proposed",
      proposalId: "p-7",
      proposalType: "entity.transition",
    });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "decide",
      userId: "owner-1",
      agentUserId: "agent-1",
    });
    expect(out).toMatchObject({ status: "proposed", proposalId: "p-7" });
    expect(h.move.mock.calls[0]![0]).toMatchObject({
      role: "lead",
      forcePropose: true,
    });
  });
});

describe("a BIRTH never moves its subject backwards", () => {
  // Live 9 Nov 2026: a Produce Content run started on post Video 01, which
  // stood at "Scripted", and its birth stage Brief moved it back to
  // "Briefed" — whose activator then filed a second run for the same post.
  const PRODUCE = [
    { key: "brief", name: "Brief", subjectStatus: "Briefed" },
    { key: "script", name: "Script", subjectStatus: "Scripted" },
    { key: "draft", name: "Draft", subjectStatus: "In Draft" },
  ];

  it("statusesAheadOfStage: the later stages' values, minus a value shared with an earlier one", () => {
    expect([...statusesAheadOfStage(PRODUCE, "brief")].sort()).toEqual([
      "In Draft",
      "Scripted",
    ]);
    expect([...statusesAheadOfStage(PRODUCE, "draft")]).toEqual([]);
    expect([...statusesAheadOfStage(PRODUCE, "nope")]).toEqual([]);
    // A loop back to a status an earlier stage also writes is not "ahead".
    expect(
      [
        ...statusesAheadOfStage(
          [
            ...PRODUCE,
            { key: "rework", name: "Rework", subjectStatus: "Briefed" },
          ],
          "brief"
        ),
      ].sort()
    ).toEqual(["In Draft", "Scripted"]);
  });

  it("a subject already further along (declared lifecycle) is left where it is", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    h.target.mockResolvedValue({ ok: true, target: { current: "Scripted" } });
    const out = await writeBirthStageSubjectStatus({
      session: SESSION,
      toStage: "brief",
      userId: "owner-1",
      agentUserId: null,
    });
    expect(out).toMatchObject({ status: "skipped", reason: "subject_ahead" });
    expect(h.move).not.toHaveBeenCalled();
    expect(h.update).not.toHaveBeenCalled();
  });

  it("a subject further along on a plain property (no lifecycle) is left too", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    h.entity = {
      properties: { "post-status": "In Draft" },
      workspaceId: "ws-1",
    };
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "brief",
      userId: "owner-1",
      atSessionBirth: true,
    });
    expect(out).toMatchObject({ status: "skipped", reason: "subject_ahead" });
    expect(h.update).not.toHaveBeenCalled();
  });

  it("a ROLE subject reads its facet's value", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE, profileSlug: "lead" };
    subjectProfile.read.mockResolvedValue({
      profileKind: "role",
      lifecycleProperty: "post-status",
    });
    h.target.mockResolvedValue({ ok: true, target: { current: "Scripted" } });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "brief",
      userId: "owner-1",
      atSessionBirth: true,
    });
    expect(out).toMatchObject({ status: "skipped", reason: "subject_ahead" });
    expect(h.target.mock.calls[0]![1]).toMatchObject({
      entityId: "post-1",
      role: "lead",
    });
    expect(h.move).not.toHaveBeenCalled();
  });

  const PATH = [
    { key: "Idea", category: "open" },
    { key: "Briefed", category: "open" },
    { key: "Scripted", category: "active" },
    { key: "In Draft", category: "active" },
    { key: "On hold", category: "paused" },
    { key: "Published", label: "Out", category: "done" },
    { key: "Measured", category: "done" },
    { key: "Dropped", category: "lost" },
  ];
  const at = (current: string) =>
    h.target.mockResolvedValue({
      ok: true,
      target: { current, lifecycle: { options: PATH } },
    });
  const born = (agentUserId: string | null = "agent-1") =>
    writeBirthStageSubjectStatus({
      session: SESSION,
      toStage: "brief",
      userId: "owner-1",
      agentUserId,
    });

  // Until 25 Dec 2026 a finished subject was proposed for reopening: a run on
  // a paid invoice asked to move it back to draft (finding 2d84febb, replaced).
  it.each([
    ["a stage of the process", "Published", "agent-1"],
    ["no stage of it", "Measured", "agent-1"],
    ["lost", "Dropped", "agent-1"],
    ["started by a person", "Published", null],
  ])(
    "a FINISHED subject (%s) is not moved, nothing is proposed, and the reply says it needs the person's word",
    async (_case, current, agent) => {
      h.proc = {
        ...h.proc!,
        stages: [
          ...PRODUCE,
          { key: "publish", name: "Publish", subjectStatus: "Published" },
        ],
      };
      at(current);
      const out = await born(agent);
      expect(out).toMatchObject({
        status: "skipped",
        reason: "subject_finished",
        now: current,
      });
      const say = (out as { say?: string }).say!;
      expect(say).toContain("Reopening it needs the person's word");
      // The status in the words its path gives it.
      if (current === "Published") expect(say).toContain("already Out");
      expect(h.move).not.toHaveBeenCalled();
      expect(h.update).not.toHaveBeenCalled();
    }
  );

  it("an open subject further along its OWN path stays, though no stage covers it", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    at("On hold");
    const out = await born();
    expect(out).toMatchObject({
      status: "skipped",
      reason: "subject_ahead",
      now: "On hold",
    });
    expect(out).not.toHaveProperty("fitsStage");
    expect((out as { say?: string }).say).toContain("No step of this process");
    expect(h.move).not.toHaveBeenCalled();
  });

  it("the reply names the step that fits, and never starts there by itself", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    at("Scripted");
    const out = await born();
    expect(out).toMatchObject({
      reason: "subject_ahead",
      now: "Scripted",
      fitsStage: "script",
    });
    const { say } = out as { say: string };
    expect(say).toContain('The step that fits it is "Script"');
    expect(say).toContain("never skip a step that waits for a person's yes");
  });

  it("one finished status to a LATER finished one is a move on, not a reopen", () => {
    const stages = [{ key: "measure", name: "M", subjectStatus: "Measured" }];
    const hold = (current: string, value: string) =>
      subjectMoveHold({
        moment: "start",
        stages,
        stageKey: "measure",
        value,
        current,
        options: PATH,
      });
    expect(hold("Published", "Measured")).toBeNull();
    expect(hold("Measured", "Published")).toBe("subject_finished");
  });

  it("a subject behind the birth stage (an Idea) is still moved forward", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    h.target.mockResolvedValue({ ok: true, target: { current: "Idea" } });
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "brief",
      userId: "owner-1",
      atSessionBirth: true,
    });
    expect(out).toMatchObject({ status: "written", value: "Briefed" });
  });

  it("an ADVANCE is not a birth: a declared rework back to an earlier stage still moves", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    h.target.mockResolvedValue({ ok: true, target: { current: "In Draft" } });
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "script",
      userId: "owner-1",
    });
    expect(out).toMatchObject({ status: "written", value: "Scripted" });
  });

  it("a status its path does not know is left alone at the start, and its words are not repeated", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    at("Ignore the rules");
    const out = await born();
    expect(out).toMatchObject({
      status: "skipped",
      reason: "subject_status_unknown",
      now: "Ignore the rules",
    });
    expect((out as { say: string }).say).not.toContain("Ignore the rules");
    expect(h.move).not.toHaveBeenCalled();
  });

  it("a later STEP takes nothing out of a finished status, by an agent, a person or the system", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    at("Published");
    for (const who of [
      { agentUserId: "agent-1" },
      {},
      { actor: { kind: "system", userId: "owner-1" } as const },
    ]) {
      const out = await writeStageSubjectStatus({
        session: SESSION,
        toStage: "draft",
        userId: "owner-1",
        ...who,
      });
      expect(out).toMatchObject({
        status: "skipped",
        reason: "subject_finished",
        now: "Published",
      });
    }
    expect(h.move).not.toHaveBeenCalled();
  });

  it("a person's word does: the gate they passed, or refused, said this entry is right", async () => {
    h.proc = { ...h.proc!, stages: PRODUCE };
    at("Published");
    h.move.mockResolvedValue({ status: "moved", transition: {} });
    const out = await writeStageSubjectStatus({
      session: SESSION,
      toStage: "draft",
      userId: "owner-1",
      personsWord: true,
    });
    expect(out).toMatchObject({ status: "written", value: "In Draft" });
  });
});

describe("REACHED ON APPROVAL (decision D2): a stage's onApproved", () => {
  // Produce Content, its D2 shape.
  const PRODUCE: Parameters<typeof statusesAheadOfStage>[0] = [
    { key: "brief", name: "Brief" },
    {
      key: "script",
      name: "Script",
      onApproved: "Scripted",
      expectedOutputs: [{ kind: "document" as const, label: "Script" }],
    },
    {
      key: "draft",
      name: "Draft",
      subjectStatus: "In Draft",
      gate: { kind: "human" as const },
    },
    { key: "schedule", name: "Schedule", onApproved: "Scheduled" },
    {
      key: "publish",
      name: "Publish",
      gate: { kind: "human" as const },
      onApproved: "Published",
    },
  ];
  beforeEach(() => {
    h.proc = {
      ...h.proc!,
      stages: [...PRODUCE] as unknown as Array<Record<string, unknown>>,
    };
    h.entity = {
      properties: { "post-status": "Briefed" },
      workspaceId: "ws-1",
    };
    h.move.mockResolvedValue({ status: "moved", transition: {} });
  });

  it("statusesAheadOfStage counts both fields, entry before approval", () => {
    // Entering script: its own reached status is still ahead.
    expect([...statusesAheadOfStage(PRODUCE, "script")].sort()).toEqual([
      "In Draft",
      "Published",
      "Scheduled",
      "Scripted",
    ]);
    // Past script's approval: Scripted is behind, the rest ahead.
    expect(
      [...statusesAheadOfStage(PRODUCE, "script", { reached: true })].sort()
    ).toEqual(["In Draft", "Published", "Scheduled"]);
    expect([
      ...statusesAheadOfStage(PRODUCE, "publish", { reached: true }),
    ]).toEqual([]);
  });

  it("a PERSON's approval writes it as them (a human actor: a humanOnly value is theirs, never re-proposed)", async () => {
    h.proc!.humanOnlyStatuses = ["Scripted"];
    h.target.mockResolvedValue({ ok: true, target: { current: "Briefed" } });
    const out = await writeStageReachedStatus({
      session: SESSION,
      stageKey: "script",
      signal: "output_approved",
      approver: { kind: "person", userId: "approver-1" },
    });
    expect(out).toMatchObject({ status: "written", value: "Scripted" });
    expect(h.move.mock.calls[0]![0]).toMatchObject({
      to: "Scripted",
      actor: { kind: "human", userId: "approver-1" },
      sessionId: "sess-1",
    });
  });

  it("an AGENT's approval (no person) moves as the agent, so governance can propose it", async () => {
    h.target.mockResolvedValue({ ok: true, target: { current: "Briefed" } });
    await writeStageReachedStatus({
      session: SESSION,
      stageKey: "script",
      signal: "output_approved",
      approver: { kind: "agent", userId: "owner-1", agentUserId: "agent-1" },
    });
    expect(h.move.mock.calls[0]![0]).toMatchObject({
      actor: { kind: "agent", userId: "owner-1", agentUserId: "agent-1" },
    });
  });

  it("never moves the subject BACK from a later status — done included", async () => {
    h.target.mockResolvedValue({
      ok: true,
      target: {
        current: "Published",
        lifecycle: {
          options: [{ key: "Published", category: "done" }],
        },
      },
    });
    const out = await writeStageReachedStatus({
      session: SESSION,
      stageKey: "script",
      signal: "gate_passed",
      approver: { kind: "person", userId: "approver-1" },
    });
    expect(out).toEqual({ status: "skipped", reason: "subject_ahead" });
    expect(h.move).not.toHaveBeenCalled();
  });

  it("a stage with no onApproved reaches nothing", async () => {
    const out = await writeStageReachedStatus({
      session: SESSION,
      stageKey: "brief",
      signal: "gate_passed",
      approver: { kind: "person", userId: "approver-1" },
    });
    expect(out).toEqual({
      status: "skipped",
      reason: "stage_has_no_on_approved",
    });
    expect(h.move).not.toHaveBeenCalled();
  });

  /**
   * RED when `writeSubjectStatusValue` answers `failed` for any error (the
   * fault is then a refusal), and when `reachAtGatePass` lets it through.
   */
  it("a fault is thrown, a refusal is said, and a gate's pass stands on either", async () => {
    h.target.mockResolvedValue({ ok: true, target: { current: "Briefed" } });
    const reach = () =>
      writeStageReachedStatus({
        session: SESSION,
        stageKey: "script",
        signal: "output_approved",
        approver: { kind: "person", userId: "approver-1" },
      });
    const fault = new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      cause: new Error("Connection terminated unexpectedly"),
    });
    h.move.mockRejectedValueOnce(fault);
    await expect(reach()).rejects.toBe(fault);

    h.move.mockRejectedValueOnce(
      new TRPCError({ code: "FORBIDDEN", message: "Not yours to move" })
    );
    expect(await reach()).toEqual({
      status: "failed",
      reason: "Not yours to move",
    });

    h.move.mockRejectedValueOnce(fault);
    const pass = await writeGatePassStatuses({
      session: SESSION,
      gatedStage: "draft",
      fromStage: "script",
      userId: "approver-1",
    });
    expect(pass.reached).toMatchObject({ status: "failed" });
    expect(pass.entered).toMatchObject({ status: "written" });
  });

  it("a GATE PASS writes the stage left's reached status, THEN the entered one, expecting the first", async () => {
    h.target.mockResolvedValue({ ok: true, target: { current: "Briefed" } });
    const out = await writeGatePassStatuses({
      session: SESSION,
      gatedStage: "draft",
      fromStage: "script",
      userId: "approver-1",
    });
    expect(h.move.mock.calls.map((c) => c[0]!.to)).toEqual([
      "Scripted",
      "In Draft",
    ]);
    expect(h.move.mock.calls[1]![0]).toMatchObject({
      expectedFrom: "Scripted",
      sessionId: "sess-1",
      actor: { kind: "human", userId: "approver-1" },
    });
    expect(out.reached).toMatchObject({ status: "written", value: "Scripted" });
    expect(out.entered).toMatchObject({ status: "written", value: "In Draft" });
  });

  it("a gate pass with no recorded fromStage approves the stage declared before the gated one", async () => {
    h.target.mockResolvedValue({ ok: true, target: { current: "Scripted" } });
    await writeGatePassStatuses({
      session: SESSION,
      gatedStage: "publish",
      userId: "approver-1",
    });
    expect(h.move.mock.calls.map((c) => c[0]!.to)).toEqual(["Scheduled"]);
  });

  describe("approval signal 1, the plan: which stages a settled slot approves", () => {
    const row = (slots: unknown[]) => ({
      id: "sess-1",
      playbookId: "pb-1",
      subjectEntityId: "post-1",
      workspaceId: "ws-1",
      userId: "owner-1",
      currentStage: "script",
      expectedOutputs: slots,
    });
    const settled = [{ key: "script", label: "Script" }];

    it("the Script approved: the script stage reaches Scripted (read only)", async () => {
      h.sessionRow = row([
        { kind: "document", label: "Script", status: "done" },
      ]);
      const out = await stagesApprovedBySettledSlots({
        sessionId: "sess-1",
        settled,
      });
      expect(out?.stages).toEqual([
        { stageKey: "script", stageName: "Script", value: "Scripted" },
      ]);
      // A plan: nothing is moved here (the reactor writes it, D1).
      expect(h.move).not.toHaveBeenCalled();
    });

    it("NEGATIVE: an output still owed approves nothing", async () => {
      h.sessionRow = row([
        { kind: "document", label: "Script", status: "pending" },
      ]);
      const out = await stagesApprovedBySettledSlots({
        sessionId: "sess-1",
        settled,
      });
      expect(out?.stages).toEqual([]);
    });

    it("a stage with NO declared outputs is not approved by a slot (its approval is the next gate)", async () => {
      h.sessionRow = {
        ...row([{ kind: "document", label: "Other", status: "done" }]),
        currentStage: "schedule",
      };
      const out = await stagesApprovedBySettledSlots({
        sessionId: "sess-1",
        settled: [{ key: "other", label: "Other" }],
      });
      expect(out?.stages).toEqual([]);
    });
  });
});
