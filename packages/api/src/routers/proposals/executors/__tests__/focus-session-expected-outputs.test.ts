/**
 * APPROVING A `focus_session/update` MUST ACTUALLY CHANGE THE DELIVERABLES.
 *
 * THE BUG. Both proposing doors (`services/focus-sessions/update-session.ts`
 * and the Hub `PATCH /focus-sessions/:id`) carry `expectedOutputs`, `addOutput`
 * and `completeOutput` into the gate payload. The executor's non-close UPDATE
 * path built its `set` from a HAND-LISTED four — `status`, `progress`, `goal`,
 * `currentStage` — and wrote that. The three output fields were never applied.
 *
 * So an agent under governance that declared a blocker (`owner: 'human'`) filed
 * a proposal, the human approved it, the executor returned SUCCESS, and the slot
 * never changed. A success receipt for a change that did not happen — the
 * severed-approval-door shape, and the reason a governed agent could not hand
 * work back at all.
 *
 * WHAT THESE PIN. That the approved patch lands, that it lands THROUGH
 * `mergeExpectedOutputs` (a raw overwrite would re-introduce the erasure that
 * merge exists to stop), and that the `owner: 'human'` completion floor holds on
 * the approved path exactly as it does on the direct one — a floor that only one
 * of two paths enforces is not a floor.
 */

import { describe, it, expect, beforeEach, vi } from "vitest";

/** Every `db.update(...).set(...)` payload, tagged by table. */
const updates: Array<{ table: string; values: Record<string, unknown> }> = [];
/** The session row both the executor and the row lock read. */
let sessionRow: Record<string, unknown> | null = null;
/** What the locked SELECT inside `updateExpectedOutputsLocked` returns. */
let lockedOutputs: unknown[] = [];

vi.mock("@synap/database", async (importOriginal) => {
  // PARTIAL mock — a total factory omitting an export kills the file at
  // COLLECTION, which reads as a pass in a summary.
  const actual = await importOriginal<typeof import("@synap/database")>();
  const tableName = (t: unknown): string =>
    t === actual.focusSessions ? "focus_sessions" : "proposals";
  const update = (table: unknown) => ({
    set: (values: Record<string, unknown>) => ({
      where: () => {
        const entry = { table: tableName(table), values };
        updates.push(entry);
        return {
          returning: async () =>
            entry.table === "focus_sessions" ? [{ ...sessionRow }] : [],
          then: (resolve: (v: unknown) => unknown) => resolve(undefined),
        };
      },
    }),
  });
  const tx = {
    select: () => {
      const b: Record<string, unknown> = {
        from: () => b,
        where: () => b,
        for: async () => [{ expectedOutputs: lockedOutputs }],
        // A slot transition's session read: none here.
        limit: async () => [],
      };
      return b;
    },
    update,
    // The proposal door's one statement (`WITH … UPDATE`).
    $with: () => ({ as: () => ({}) }),
    with() {
      return this;
    },
  };
  return {
    ...actual,
    db: {
      // The proposal door's one statement (`WITH … UPDATE`).
      $with: () => ({ as: () => ({}) }),
      with() {
        return this;
      },
      query: { focusSessions: { findFirst: async () => sessionRow } },
      // Two reads go through `db.select`: the executor's idempotency read
      // (awaited after `.where`: this proposal is still pending) and the undo
      // snapshot (`readSessionUndoSnapshot`, `.where(...).limit(1)`: the
      // session's restorable columns, read from the same row as the executor).
      select: () => {
        const b: Record<string, unknown> = {
          from: () => b,
          where: () => ({
            then: (
              resolve: (v: unknown) => unknown,
              reject?: (e: unknown) => unknown
            ) => Promise.resolve([{ status: "pending" }]).then(resolve, reject),
            limit: async () =>
              sessionRow
                ? [
                    {
                      title: sessionRow.title ?? null,
                      goal: sessionRow.goal ?? null,
                      progress: sessionRow.progress ?? null,
                      projectId: sessionRow.projectId ?? null,
                    },
                  ]
                : [],
          }),
        };
        return b;
      },
      update,
      transaction: async (cb: (t: unknown) => unknown) => cb(tx),
    },
  };
});

vi.mock("../../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => {},
}));

/** The declared-grade producer (W5): which sessions an approval reconciled. */
const gradeReconciles = vi.hoisted(() => [] as string[]);
vi.mock(
  "../../../../services/focus-sessions/evaluations/record.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    fileDeclaredGradeSlots: async (sessionId: string) => {
      gradeReconciles.push(sessionId);
      return { filed: [], outputs: null };
    },
  })
);

import { proposalExecRegistry } from "../../execution-registry.js";
import type { ProposalExecutorArgs } from "../../execution-registry.js";
import { registerFocusSessionExecutors } from "../focus-session.js";

const SESSION_ID = "11111111-2222-4333-8444-555555555555";
const KEY = "focus_session/update";

function args(
  data: Record<string, unknown>,
  agentUserId: string | null = "agent-1"
): ProposalExecutorArgs {
  return {
    proposal: {
      id: "p-1",
      targetType: "focus_session",
      targetId: SESSION_ID,
      proposalType: "update",
      workspaceId: "ws-1",
      sessionId: SESSION_ID,
      projectId: null,
      agentUserId,
      sourceMessageId: null,
      // The gate payload lives at `proposals.data.data` — the request-shaped
      // envelope wraps it, and the executor reads the inner object.
      data: { data: { id: SESSION_ID, ...data } },
    },
    payload: null,
    userId: "human-1",
    input: { proposalId: "p-1" },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {
      db: null,
      emitProposalReviewed: () => {},
      reportProposalOutcome: () => {},
      stampProjectMembership: async () => {},
      resolveMessagingAccountForPlatform: async () => null,
    } as unknown as ProposalExecutorArgs["deps"],
  } as unknown as ProposalExecutorArgs;
}

/** The deliverables array the approval actually wrote, if it wrote one. */
function writtenOutputs(): Record<string, unknown>[] | undefined {
  const row = [...updates]
    .reverse()
    .find((u) => u.table === "focus_sessions" && u.values.expectedOutputs);
  return row?.values.expectedOutputs as Record<string, unknown>[] | undefined;
}

async function approve(
  data: Record<string, unknown>,
  agentUserId: string | null = "agent-1"
) {
  const executor = proposalExecRegistry.resolveExact(KEY)!;
  return (await executor.execute(args(data, agentUserId))) as unknown as Record<
    string,
    unknown
  >;
}

beforeEach(() => {
  registerFocusSessionExecutors();
  updates.length = 0;
  gradeReconciles.length = 0;
  sessionRow = {
    id: SESSION_ID,
    status: "active",
    userId: "human-1",
    workspaceId: "ws-1",
    goal: "Ship the ownership pair",
    progress: 40,
  };
  lockedOutputs = [
    { kind: "document", label: "Launch brief", delegatedTo: "researcher" },
  ];
});

describe("focus_session/update — the SUBJECT anchor half of an approval", () => {
  /**
   * The same defect class as the deliverables above, one field over: the
   * executor's `set` is HAND-LISTED, so a field added to the gate payload by
   * both proposing doors and not added here approves as SUCCESS and changes
   * nothing. `subjectEntityId` was added to both doors on 2026-09-08 and is
   * pinned here in the same wave rather than discovered months later.
   */
  const sessionSet = () =>
    [...updates].reverse().find((u) => u.table === "focus_sessions")?.values;

  it("APPLIES an approved subject re-point", async () => {
    const result = await approve({
      goal: "Ship the ownership pair",
      subjectEntityId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
    expect(result.success).toBe(true);
    expect(sessionSet()).toMatchObject({
      subjectEntityId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    });
  });

  it("APPLIES an approved CLEAR — null must survive the executor too", async () => {
    // The discriminating case: a `typeof === "string"` test (the shape every
    // sibling field in this `set` uses) passes the re-point test above and
    // silently drops the clear, so an approved "remove the subject" would be a
    // success receipt for nothing. This row is the only one that rules it out.
    await approve({ goal: "g", subjectEntityId: null });
    expect(sessionSet()).toHaveProperty("subjectEntityId", null);
  });

  it("leaves the anchor alone when the proposal carried none", async () => {
    await approve({ goal: "g", progress: 60 });
    expect(sessionSet()).not.toHaveProperty("subjectEntityId");
  });
});

/**
 * C6 (2026-10-21). Live: an agent filed a rename carrying `expectedOutputs: []`;
 * the founder approved it and every declared deliverable of session 9dc5da0c
 * was deleted ("Founder approves both specs" among them). An AGENT's list adds
 * and updates; only a person's list replaces; withdrawing is its own verb.
 */
describe("focus_session/update — an agent's list never deletes (C6)", () => {
  it("an AGENT's empty list keeps every stored slot", async () => {
    await approve({ expectedOutputs: [] });
    expect(writtenOutputs()!.map((o) => o.label)).toEqual(["Launch brief"]);
  });

  it("an AGENT's partial list updates what it names and keeps the rest", async () => {
    lockedOutputs = [
      { kind: "document", label: "Launch brief", delegatedTo: "researcher" },
      {
        kind: "decision",
        label: "Founder approves both specs",
        owner: "human",
      },
    ];
    await approve({
      expectedOutputs: [
        { kind: "report", label: "Launch brief" },
        { kind: "entity", label: "Signed NDA" },
      ],
    });
    const written = writtenOutputs()!;
    expect(written.map((o) => o.label)).toEqual([
      "Launch brief",
      "Founder approves both specs",
      "Signed NDA",
    ]);
    expect(written[0]).toMatchObject({
      kind: "report",
      delegatedTo: "researcher",
    });
  });

  it("CONTROL — a PERSON's list still replaces (the browser board's edit)", async () => {
    await approve({ expectedOutputs: [] }, null);
    expect(writtenOutputs()).toEqual([]);
  });

  it("retireOutput withdraws a slot: kept, stamped, no longer owed", async () => {
    const result = await approve({ retireOutput: "Launch brief" });
    expect(result.success).toBe(true);
    const [slot] = writtenOutputs()!;
    expect(slot).toMatchObject({
      label: "Launch brief",
      retiredReason: "withdrawn",
      delegatedTo: "researcher",
    });
    expect(typeof slot!.retiredAt).toBe("string");
  });

  it("a retireReason in the proposal data changes nothing in the replay", async () => {
    const plain = await approve({ retireOutput: "Launch brief" });
    const plainWritten = writtenOutputs();
    const worded = await approve({
      retireOutput: "Launch brief",
      retireReason: "Superseded by the video",
    });
    expect(worded.success).toBe(plain.success);
    const [slot] = writtenOutputs()!;
    expect(slot).toMatchObject({
      label: "Launch brief",
      retiredReason: "withdrawn",
      delegatedTo: "researcher",
    });
    // The words are the card's; the slot never stores them.
    expect(JSON.stringify(writtenOutputs())).not.toContain("Superseded");
    expect(Object.keys(slot!).sort()).toEqual(
      Object.keys(plainWritten![0]!).sort()
    );
  });

  it("retireOutput never withdraws a delivered slot, and says so", async () => {
    lockedOutputs = [
      { kind: "document", label: "Launch brief", status: "done" },
    ];
    const result = await approve({ retireOutput: "Launch brief" });
    expect(writtenOutputs()![0]).not.toHaveProperty("retiredAt");
    expect(JSON.stringify(result)).toContain("already delivered");
  });
});

describe("focus_session/update — the deliverables half of an approval", () => {
  it("applies a wholesale expectedOutputs patch instead of dropping it", async () => {
    const result = await approve({
      goal: "Ship the ownership pair",
      expectedOutputs: [
        { kind: "document", label: "Launch brief" },
        { kind: "entity", label: "Signed NDA" },
      ],
    });

    expect(result.success).toBe(true);
    const written = writtenOutputs();
    expect(written).toBeDefined();
    expect(written!.map((o) => o.label)).toEqual([
      "Launch brief",
      "Signed NDA",
    ]);
  });

  it("goes THROUGH the merge — a naive patch cannot erase the delegation", async () => {
    await approve({
      expectedOutputs: [{ kind: "document", label: "Launch brief" }],
    });
    // The client sent two fields; the stored delegation survives because the
    // executor uses `mergeExpectedOutputs`, not a raw overwrite.
    expect(writtenOutputs()![0]).toMatchObject({ delegatedTo: "researcher" });
  });

  it("applies addOutput — including an agent declaring a blocker", async () => {
    await approve({
      addOutput: {
        kind: "entity",
        label: "Signed NDA",
        owner: "human",
        blockedReason: "physical",
        why: "Someone has to sign the paper copy",
      },
    });

    const added = writtenOutputs()!.at(-1)!;
    expect(added).toMatchObject({
      label: "Signed NDA",
      owner: "human",
      blockedReason: "physical",
      status: "pending",
    });
    // The server-observed clock is stamped on the approved path too.
    expect(added.owedSince).toEqual(expect.any(String));
  });

  // The executor's addOutput schema was a HAND-LISTED six-field pick that left
  // out `ref`: a governed addOutput pointing the person at a page lost the
  // pointer on approval. It is now DERIVED from the declarable field list, so
  // `ref` and the new `ask` ride through by existing.
  it("carries the declared ref AND ask through an approved addOutput", async () => {
    await approve({
      addOutput: {
        kind: "entity",
        label: "Stripe key",
        owner: "human",
        blockedReason: "credential",
        why: "The restricted key for the live account",
        ref: { url: "https://dashboard.stripe.com/apikeys" },
        ask: { mode: "act", url: "https://dashboard.stripe.com/apikeys" },
      },
    });

    const added = writtenOutputs()!.at(-1)!;
    expect(added.ref).toEqual({ url: "https://dashboard.stripe.com/apikeys" });
    expect(added.ask).toEqual({
      mode: "act",
      url: "https://dashboard.stripe.com/apikeys",
    });
  });

  it("still refuses a server-stamped receipt smuggled into an approved addOutput", async () => {
    await approve({
      addOutput: {
        kind: "entity",
        label: "Forged",
        attestedBy: "someone",
        answer: {
          text: "x",
          messageId: null,
          answeredBy: "a",
          answeredAt: "t",
        },
      },
    });
    const added = writtenOutputs()!.at(-1)!;
    expect(added.label).toBe("Forged");
    expect(added).not.toHaveProperty("attestedBy");
    expect(added).not.toHaveProperty("answer");
  });

  it("applies completeOutput on a slot the agent owns — as the agent's CLAIM (A3)", async () => {
    await approve({ completeOutput: "Launch brief" });
    // Approving the patch records the claim; `done` stays the evidence
    // verdict's (`satisfyClaimsByEvidence`), never this write's.
    expect(writtenOutputs()![0]).toMatchObject({ claimedDone: true });
    expect(writtenOutputs()![0]).not.toHaveProperty("status", "done");
  });

  it("honours the human-owned floor on the APPROVED path too", async () => {
    lockedOutputs = [
      {
        kind: "entity",
        label: "Signed NDA",
        owner: "human",
        blockedReason: "physical",
      },
    ];
    await approve({ completeOutput: "Signed NDA" });
    // A floor only the direct door enforces is not a floor: the approved path
    // would otherwise be the way around it.
    expect(writtenOutputs()![0]).not.toHaveProperty("status");
  });

  it("REPORTS that refusal to the approver — success is not the whole story", async () => {
    lockedOutputs = [
      {
        kind: "entity",
        label: "Signed NDA",
        owner: "human",
        blockedReason: "physical",
      },
    ];
    const result = await approve({
      goal: "Ship the ownership pair",
      completeOutput: "Signed NDA",
    });

    // The rest of the patch landed, so `success: true` is honest — but a bare
    // success is a receipt for a change that did not happen. The reviewer has
    // to be TOLD which half was declined and why.
    expect(result.success).toBe(true);
    expect(result.refusals).toBeDefined();
    expect((result.refusals as string[])[0]).toContain("Signed NDA");
    expect((result.refusals as string[])[0]).toContain("human");
  });

  it("says nothing when there was nothing to refuse", async () => {
    const done = await approve({ completeOutput: "Launch brief" });
    expect(done.refusals).toBeUndefined();
    // A goal change rides with the goal it replaces (`session-update-goal.ts`).
    const scalarOnly = await approve({
      goal: "A new goal",
      previousGoal: "Ship the ownership pair",
    });
    expect(scalarOnly.refusals).toBeUndefined();
  });

  it("takes no output lock at all when the proposal carried none", async () => {
    await approve({
      goal: "A new goal",
      previousGoal: "Ship the ownership pair",
      progress: 60,
    });
    expect(writtenOutputs()).toBeUndefined();
    const scalar = updates.find((u) => u.table === "focus_sessions")!;
    expect(scalar.values).toMatchObject({ goal: "A new goal", progress: 60 });
  });
});

/**
 * W5 review (item 5): the governed path keeps declared grades in step as the
 * direct door does. An approved criteria change reaches the declared-grade
 * producer; an approval that carries no criteria does not.
 */
describe("focus_session/update — an approved criteria change files declared grades", () => {
  it("an approved criteria change reconciles the session's grade slots", async () => {
    const result = await approve({
      criteria: [
        {
          key: "copy-reads-well",
          statement: "The landing copy reads well",
          check: { kind: "human" },
          outputKey: "landing-copy",
        },
      ],
    });
    expect(result.success).toBe(true);
    expect(gradeReconciles).toEqual([SESSION_ID]);
  });

  it("CONTROL: an approval with no criteria reconciles nothing", async () => {
    await approve({ goal: "g", progress: 60 });
    expect(gradeReconciles).toEqual([]);
  });
});
