/**
 * Approving a BATCH run proposal (one import's leads, coalesced into ONE
 * proposal by `proposeRulePlaybookRun`) starts ONE run per subject, through
 * the same door a single proposal uses (`playbooks.run`), at most
 * `BATCH_RUN_CONCURRENCY` at a time. A single proposal starts exactly its one
 * run, as before. Rejecting a proposal never reaches an executor (the reject
 * door has none), so a rejected batch starts nothing.
 *
 * Driven through the REAL registered `playbook/run` executor with the database
 * and the playbooks router replaced by recorders: what is pinned is WHICH runs
 * the approval starts and how many at once.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({
  runs: [] as Array<Record<string, unknown>>,
  inFlight: 0,
  maxInFlight: 0,
  failFor: new Set<string>(),
  /** Subjects whose run is already live: the run door answers `already_running`. */
  liveFor: new Set<string>(),
  sets: [] as Array<Record<string, unknown>>,
  /** Rules whose right to start the playbook on their own was renewed. */
  pinned: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const chain = (result: unknown) => {
    const q: Record<string, unknown> = {};
    for (const k of ["from", "where", "limit"]) q[k] = () => q;
    q.set = (v: Record<string, unknown>) => {
      h.sets.push(v);
      return q;
    };
    q.returning = async () => result;
    q.then = (res: (v: unknown) => unknown) =>
      Promise.resolve(result).then(res);
    return q;
  };
  return {
    ...actual,
    db: {
      // The proposal door's one statement (`WITH … UPDATE`).
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      select: () => chain([{ status: "pending" }]),
      update: () => chain([{ id: "claimed" }]),
      query: {
        playbooks: {
          findFirst: async () => ({
            id: "pb-1",
            name: "Qualify a lead",
            params: [],
            subjectProfile: { profileSlug: "lead" },
          }),
        },
      },
    },
    getWorkspaceMembership: async () => ({ role: "owner" }),
    ownedByPerson: async () => true,
    pinAutomationPlaybooks: async (_db: unknown, automationId: string) => {
      h.pinned.push(automationId);
    },
  };
});
vi.mock("../../../playbooks.js", () => ({
  playbooksRouter: {
    createCaller: () => ({
      run: async (args: Record<string, unknown>) => {
        h.inFlight += 1;
        h.maxInFlight = Math.max(h.maxInFlight, h.inFlight);
        await new Promise((r) => setTimeout(r, 5));
        h.inFlight -= 1;
        h.runs.push(args);
        if (h.failFor.has(args.subjectId as string)) {
          throw new Error("subject gone");
        }
        if (h.liveFor.has(args.subjectId as string)) {
          return {
            status: "already_running",
            session: { id: `live-${args.subjectId as string}` },
            run: null,
            message: "already running on this record",
          };
        }
        return {
          status: "running",
          session: { id: `session-${args.subjectId as string}` },
          run: { id: `run-${args.subjectId as string}` },
        };
      },
    }),
  },
}));

import {
  registerPlaybookExecutors,
  BATCH_RUN_CONCURRENCY,
} from "../playbook.js";
import { proposalExecRegistry } from "../../execution-registry.js";

registerPlaybookExecutors();
const executor = proposalExecRegistry.resolveExact("playbook/run")!;

const approve = (
  inner: Record<string, unknown>,
  outer: Record<string, unknown> = {},
  agentUserId: string | null = null,
  extra: Record<string, unknown> = {}
) =>
  executor.execute({
    ...extra,
    proposal: {
      id: "p-1",
      workspaceId: "ws-1",
      targetType: "playbook",
      proposalType: "run",
      agentUserId,
      subjectUserId: "owner-1",
      sourceMessageId: null,
      data: { ...outer, data: { playbookId: "pb-1", params: {}, ...inner } },
    },
    userId: "owner-1",
    input: { proposalId: "p-1" },
    deps: {
      reportProposalOutcome: vi.fn(),
      emitProposalReviewed: vi.fn(),
    },
  } as never) as unknown as Promise<Record<string, unknown>>;

beforeEach(() => {
  h.runs.length = 0;
  h.inFlight = 0;
  h.maxInFlight = 0;
  h.failFor.clear();
  h.liveFor.clear();
  h.sets.length = 0;
  h.pinned.length = 0;
});

/** The `data.runResult` the approval stamped on the proposal, if any. */
const stampedRunResult = () =>
  (
    h.sets.find((v) => v.status === "approved")?.data as
      | {
          runResult?: {
            started: Array<Record<string, unknown>>;
            failed: string[];
            skipped?: Array<Record<string, unknown>>;
          };
        }
      | undefined
  )?.runResult;

describe("approving a batch run proposal", () => {
  it("starts ONE run per subject, through the same door, a few at a time", async () => {
    const subjects = Array.from({ length: 10 }, (_, i) => `lead-${i}`);
    const res = await approve({ subjectId: subjects[0], subjectIds: subjects });
    expect(h.runs.map((r) => r.subjectId).sort()).toEqual([...subjects].sort());
    expect(h.runs.every((r) => r.playbookId === "pb-1")).toBe(true);
    expect(h.maxInFlight).toBeLessThanOrEqual(BATCH_RUN_CONCURRENCY);
    expect(h.maxInFlight).toBeGreaterThan(1);
    expect(res).toMatchObject({
      success: true,
      batch: { started: 10, failed: [] },
    });
    // Every started run is recorded ON the proposal, with the session to open.
    const receipt = stampedRunResult();
    expect(receipt?.started).toHaveLength(10);
    expect(
      receipt!.started.map((r) => `${r.subjectId}>${r.sessionId}`).sort()
    ).toEqual(subjects.map((s) => `${s}>session-${s}`).sort());
    expect(receipt?.failed).toEqual([]);
  });

  it("a subject that can no longer run is reported, never stops its siblings", async () => {
    h.failFor.add("lead-2");
    const subjects = ["lead-0", "lead-1", "lead-2", "lead-3"];
    const res = await approve({ subjectId: subjects[0], subjectIds: subjects });
    expect(h.runs).toHaveLength(4);
    expect(res).toMatchObject({ batch: { started: 3, failed: ["lead-2"] } });
    expect(stampedRunResult()?.failed).toEqual(["lead-2"]);
  });

  it("a subject whose run is already live is SKIPPED with that run, never failed", async () => {
    h.liveFor.add("lead-2");
    const subjects = ["lead-0", "lead-1", "lead-2", "lead-3"];
    const res = await approve({ subjectId: subjects[0], subjectIds: subjects });
    expect(h.runs).toHaveLength(4);
    expect(res).toMatchObject({
      success: true,
      batch: { started: 3, failed: [], skipped: ["lead-2"] },
    });
    const receipt = stampedRunResult();
    expect(receipt?.failed).toEqual([]);
    expect(receipt?.skipped).toEqual([
      {
        subjectId: "lead-2",
        sessionId: "live-lead-2",
        reason: "already_running",
      },
    ]);
    expect(receipt?.started.map((r) => r.subjectId).sort()).toEqual([
      "lead-0",
      "lead-1",
      "lead-3",
    ]);
  });

  it("a batch whose FIRST subject is already running still runs the rest", async () => {
    h.liveFor.add("lead-0");
    const subjects = ["lead-0", "lead-1", "lead-2"];
    const res = await approve({ subjectId: subjects[0], subjectIds: subjects });
    expect(h.runs.map((r) => r.subjectId).sort()).toEqual(subjects);
    expect(res).toMatchObject({
      success: true,
      batch: { started: 2, failed: [], skipped: ["lead-0"] },
    });
    // The session to open next is one the approval STARTED, never the live one.
    expect(["session-lead-1", "session-lead-2"]).toContain(res.primaryId);
    expect(stampedRunResult()?.skipped).toEqual([
      {
        subjectId: "lead-0",
        sessionId: "live-lead-0",
        reason: "already_running",
      },
    ]);
  });

  it("a single proposal starts exactly its one run and records its session", async () => {
    const res = await approve({ subjectId: "lead-solo" });
    expect(h.runs.map((r) => r.subjectId)).toEqual(["lead-solo"]);
    expect(res).not.toHaveProperty("batch");
    // The session the approval created is on the proposal (the door the
    // person opens next) and in the approve response.
    expect(stampedRunResult()).toEqual({
      started: [
        {
          subjectId: "lead-solo",
          sessionId: "session-lead-solo",
          runId: "run-lead-solo",
        },
      ],
      failed: [],
    });
    expect(res).toMatchObject({ primaryId: "session-lead-solo" });
  });

  it("a run that starts after an earlier failed attempt clears that failure", async () => {
    await approve(
      { subjectId: "lead-solo" },
      { failure: { errorClass: "validation" }, automationId: "auto-1" }
    );
    const approved = h.sets.find((v) => v.status === "approved")!;
    expect(approved.rejectionReason).toBeNull();
    const data = approved.data as Record<string, unknown>;
    expect(data).not.toHaveProperty("failure");
    // Everything else the proposal carried is kept.
    expect(data.automationId).toBe("auto-1");
    expect(data.data).toMatchObject({ subjectId: "lead-solo" });
  });
});

describe("approving an AGENT-filed run proposal", () => {
  it("the person who approved owns the run; the agent that asked is on its roster", async () => {
    await approve(
      { subjectId: "post-1", agentIds: ["agent-extra"] },
      {},
      "agent-asker"
    );
    expect(h.runs).toHaveLength(1);
    // No `agentUserId` reaches the run door: it would make the AGENT the
    // session's owner (runPlaybook's actorId) and hide it from the person.
    expect(h.runs[0]).not.toHaveProperty("agentUserId");
    expect(h.runs[0].agentIds).toEqual(["agent-asker", "agent-extra"]);
  });
});

describe("approving a run proposed as a detour", () => {
  it("replays parentSessionId AND suspendedIntent, so the parent waits", async () => {
    await approve({
      subjectId: "lead-1",
      parentSessionId: "parent-1",
      suspendedIntent: "was about to qualify the lead",
    });
    expect(h.runs).toHaveLength(1);
    expect(h.runs[0]).toMatchObject({
      parentSessionId: "parent-1",
      suspendedIntent: "was about to qualify the lead",
    });
  });

  it("a slice (parent, no suspendedIntent) stays a slice", async () => {
    await approve({ subjectId: "lead-1", parentSessionId: "parent-1" });
    expect(h.runs[0]).toMatchObject({ parentSessionId: "parent-1" });
    expect(h.runs[0]).not.toHaveProperty("suspendedIntent");
  });

  it("never replays a suspendedIntent without a parent", async () => {
    await approve({ subjectId: "lead-1", suspendedIntent: "orphan" });
    expect(h.runs[0]).not.toHaveProperty("suspendedIntent");
  });
});

describe("a rule's run, approved by its owner", () => {
  const automationId = "3b7c1f0e-0000-4000-8000-000000000001";

  it("on the pod's sheet: renews the rule's right to start it on its own", async () => {
    await approve({ subjectId: "lead-0" }, { automationId });
    expect(h.runs).toHaveLength(1);
    expect(h.pinned).toEqual([automationId]);
  });

  it("by a tap inside an app: starts this run and renews nothing", async () => {
    await approve({ subjectId: "lead-0" }, { automationId }, null, {
      thisRunOnly: true,
    });
    expect(h.runs).toHaveLength(1);
    expect(h.pinned).toEqual([]);
  });
});
