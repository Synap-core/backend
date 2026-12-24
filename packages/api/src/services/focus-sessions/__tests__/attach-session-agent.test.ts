import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * `attachSessionAgent` — the ONE append-only door onto `focus_sessions.agentIds`.
 *
 * Three properties, all of which the wholesale writers it replaces lack:
 * idempotency, an owner floor, and a row lock around the read-modify-write.
 *
 * DB-free: the transaction is mocked at the shape the door actually uses
 * (`select().from().where().for("update")` then `update().set().where()`), so
 * what these assert is the row the door would write.
 */

const {
  rows,
  sets,
  lockedWith,
  forMode,
  updateWhereCalls,
  expireCalls,
  actioned,
  owed,
  order,
} = vi.hoisted(() => ({
  rows: { current: [] as unknown[] },
  sets: [] as Record<string, unknown>[],
  lockedWith: [] as unknown[],
  forMode: [] as string[],
  updateWhereCalls: { count: 0 },
  expireCalls: [] as Array<{ input: unknown; executor: unknown }>,
  actioned: [] as string[][],
  /** Each fact owed: the executor it was owed on, and the fact. */
  owed: [] as Array<{ executor: unknown; fact: Record<string, unknown> }>,
  /** owe / commit / dispatch, in the order they happened. */
  order: [] as string[],
}));

// The outbox door: what the attach owes, on which executor, and when it is
// delivered (the outbox itself is proven on PGlite, `orchestration-facts-owed`).
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/events")>()),
  oweEvent: async (executor: unknown, fact: Record<string, unknown>) => {
    owed.push({ executor, fact });
    order.push("owe");
    return { id: `owed-${owed.length}`, at: new Date(), type: "t" };
  },
  dispatchOwed: async (o: unknown) => {
    order.push(`dispatch:${JSON.stringify(o)}`);
    return 1;
  },
}));

vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({
    markProposalNotificationsActioned: (ids: string[]) => actioned.push(ids),
  })
);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const tx = {
    select: () => {
      const b: Record<string, unknown> = {
        from: () => b,
        where: (cond: unknown) => {
          lockedWith.push(cond);
          return b;
        },
        for: (mode: string) => {
          forMode.push(mode);
          return Promise.resolve(rows.current);
        },
      };
      return b;
    },
    update: () => ({
      set: (patch: Record<string, unknown>) => {
        sets.push(patch);
        return {
          where: () => {
            updateWhereCalls.count += 1;
            return Promise.resolve(undefined);
          },
        };
      },
    }),
  };
  return {
    ...actual,
    db: {
      transaction: vi.fn(async (cb: (t: unknown) => unknown) => {
        const out = await cb(tx);
        order.push("commit");
        return out;
      }),
    },
    // Its SQL is proven on PGlite (`retire-satisfied-proposals.hand-offs.pglite.test.ts`);
    // here: the door hands it the pair, in the locked transaction.
    retireProposalsSatisfiedBy: async (input: unknown, executor: unknown) => {
      expireCalls.push({ input, executor });
      return ["handoff-1"];
    },
  };
});

import { attachSessionAgent } from "../attach-session-agent.js";

/** Every string leaf in a (circular) drizzle SQL object graph. */
function boundStrings(node: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      out.push(v);
      return;
    }
    if (v === null || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    for (const child of Object.values(v as Record<string, unknown>))
      walk(child);
  };
  walk(node);
  return out;
}

const SESSION = "11111111-1111-1111-1111-111111111111";

describe("attachSessionAgent", () => {
  beforeEach(() => {
    sets.length = 0;
    lockedWith.length = 0;
    forMode.length = 0;
    updateWhereCalls.count = 0;
    rows.current = [];
    expireCalls.length = 0;
    actioned.length = 0;
    owed.length = 0;
    order.length = 0;
  });

  it("appends an agent that is not yet on the roster", async () => {
    rows.current = [{ agentIds: ["agent-1"] }];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-2",
      userId: "user-a",
    });

    expect(result).toEqual({
      status: "attached",
      agentIds: ["agent-1", "agent-2"],
      added: true,
    });
    expect(sets).toHaveLength(1);
    expect(sets[0]!.agentIds).toEqual(["agent-1", "agent-2"]);
  });

  it("seeds an empty roster", async () => {
    rows.current = [{ agentIds: [] }];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-1",
      userId: "user-a",
    });

    expect(result).toMatchObject({ agentIds: ["agent-1"], added: true });
  });

  it("tolerates a NULL column (the default is `[]`, but rows predate it)", async () => {
    rows.current = [{ agentIds: null }];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-1",
      userId: "user-a",
    });

    expect(result).toMatchObject({ agentIds: ["agent-1"], added: true });
  });

  it("IS IDEMPOTENT — re-attaching writes nothing and is not an error", async () => {
    rows.current = [{ agentIds: ["agent-1", "agent-2"] }];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-2",
      userId: "user-a",
    });

    expect(result).toEqual({
      status: "attached",
      agentIds: ["agent-1", "agent-2"],
      added: false,
    });
    // The point of idempotency: no duplicate, and no write at all.
    expect(sets).toHaveLength(0);
    expect(updateWhereCalls.count).toBe(0);
  });

  it("SETTLES the pending hand-offs of the pair, even when the agent was already on (5de7efaa)", async () => {
    rows.current = [{ agentIds: ["agent-2"] }];

    await attachSessionAgent({
      sessionId: SESSION,
      agentId: " agent-2 ",
      userId: "user-a",
      viaProposalId: "approving-1",
    });

    expect(expireCalls).toHaveLength(1);
    expect(expireCalls[0]!.input).toEqual({
      kind: "agent_attached",
      sessionId: SESSION,
      agentId: "agent-2",
      landedByProposalId: "approving-1",
    });
    // In the locked transaction, not on the pool.
    expect(expireCalls[0]!.executor).toHaveProperty("select");
    expect(actioned).toEqual([["handoff-1"]]);
  });

  it("REFUSES a session that is not the caller's — indistinguishable from missing", async () => {
    // The owner floor lives in the load predicate, so an unowned session simply
    // does not come back.
    rows.current = [];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-2",
      userId: "someone-else",
    });

    expect(result).toEqual({ status: "not_found" });
    expect(sets).toHaveLength(0);
  });

  it("floors the load on BOTH the session id and the owner", async () => {
    rows.current = [{ agentIds: [] }];

    await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-1",
      userId: "user-a",
    });

    // The predicate is a real drizzle `and(eq(id), eq(userId))`. Its SQL object
    // graph is circular (a column points back at its table), so collect the
    // BOUND STRING VALUES instead of stringifying it — dropping the owner half
    // then reads red rather than becoming a silent cross-user write.
    expect(boundStrings(lockedWith[0])).toEqual(
      expect.arrayContaining([SESSION, "user-a"])
    );
  });

  it("takes the row lock — the RMW cannot lose a concurrent attach", async () => {
    rows.current = [{ agentIds: [] }];

    await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-1",
      userId: "user-a",
    });

    expect(forMode).toEqual(["update"]);
  });

  it("OWES the hand-off in the locked transaction, and delivers it only after commit", async () => {
    rows.current = [{ agentIds: ["agent-1"], workspaceId: "ws-1" }];

    await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-2",
      userId: "user-a",
      viaProposalId: "approving-1",
    });

    expect(owed).toHaveLength(1);
    // The executor the hand-offs were settled on: the locked transaction.
    expect(owed[0]!.executor).toBe(expireCalls[0]!.executor);
    expect(owed[0]!.fact).toMatchObject({
      subjectType: "focus_session",
      action: "agent_handed",
      subjectId: SESSION,
      userId: "user-a",
      workspaceId: "ws-1",
      sessionId: SESSION,
      delivery: "full",
      data: {
        sessionId: SESSION,
        agentUserId: "agent-2",
        role: null,
        rehanded: false,
        viaProposalId: "approving-1",
        handedAt: expect.any(String),
      },
    });
    // Owed before the commit, delivered after it: once.
    expect(order).toEqual([
      "owe",
      "commit",
      expect.stringMatching(/^dispatch:\{"id":"owed-1"/),
    ]);
  });

  it("a hand again in ANOTHER role owes the hand-off too (rehanded)", async () => {
    rows.current = [{ agentIds: ["agent-2"], metadata: {} }];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-2",
      userId: "user-a",
      role: "reviewer",
    });

    expect(result).toMatchObject({ added: false, rehanded: true });
    expect(owed).toHaveLength(1);
    expect(owed[0]!.fact).toMatchObject({
      action: "agent_handed",
      data: { agentUserId: "agent-2", role: "reviewer", rehanded: true },
    });
  });

  it("an attach that writes nothing owes nothing", async () => {
    rows.current = [{ agentIds: ["agent-2"] }];

    await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-2",
      userId: "user-a",
    });
    rows.current = [];
    await attachSessionAgent({
      sessionId: SESSION,
      agentId: "agent-3",
      userId: "someone-else",
    });

    expect(owed).toEqual([]);
    expect(order.filter((o) => o.startsWith("dispatch"))).toEqual([]);
  });

  it("in the CALLER's transaction: owed there, handed back to deliver after ITS commit, never delivered here", async () => {
    rows.current = [{ agentIds: [] }];
    const callerTx = (
      (await import("@synap/database")).db as unknown as {
        transaction: (cb: (t: unknown) => unknown) => Promise<unknown>;
      }
    ).transaction;
    const afterCommit: unknown[] = [];

    await callerTx(async (tx) =>
      attachSessionAgent({
        sessionId: SESSION,
        agentId: "agent-1",
        userId: "user-a",
        tx: tx as never,
        owedAfterCommit: afterCommit as never,
      })
    );

    expect(owed).toHaveLength(1);
    expect(afterCommit).toEqual([
      { id: "owed-1", at: expect.any(Date), type: "t" },
    ]);
    expect(order.filter((o) => o.startsWith("dispatch"))).toEqual([]);
  });

  it("rejects an empty agent id rather than writing a blank roster entry", async () => {
    rows.current = [{ agentIds: [] }];

    const result = await attachSessionAgent({
      sessionId: SESSION,
      agentId: "   ",
      userId: "user-a",
    });

    expect(result).toEqual({ status: "not_found" });
    expect(sets).toHaveLength(0);
  });
});
