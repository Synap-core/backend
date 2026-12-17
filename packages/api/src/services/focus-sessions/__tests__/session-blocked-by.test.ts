/**
 * `session --blocked_by--> session` — the producer's owner floor and drop
 * semantics, and the reader's TWO-DIRECTION batch projection.
 *
 * The db is a chainable stub: every builder method returns the same thenable,
 * which resolves to the next queued result. That is enough to assert the shape
 * of what the reader returns and WHETHER the producer wrote at all — the two
 * things a caller depends on.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { queue, calls, dbStub } = vi.hoisted(() => {
  const queue: unknown[][] = [];
  const calls: Array<{ method: string; args: unknown[] }> = [];

  function chain(): Record<string, unknown> {
    const node: Record<string, unknown> = {
      then(resolve: (v: unknown) => unknown) {
        return Promise.resolve(queue.shift() ?? []).then(resolve);
      },
    };
    for (const m of [
      "select",
      "from",
      "where",
      "limit",
      "innerJoin",
      "values",
      "onConflictDoNothing",
      "returning",
    ]) {
      node[m] = (...args: unknown[]) => {
        calls.push({ method: m, args });
        return node;
      };
    }
    return node;
  }

  const shared = chain();
  const dbStub: Record<string, unknown> = {
    select: (...a: unknown[]) =>
      (shared.select as (...x: unknown[]) => unknown)(...a),
    insert: (...a: unknown[]) => {
      calls.push({ method: "insert", args: a });
      return shared;
    },
    delete: (...a: unknown[]) => {
      calls.push({ method: "delete", args: a });
      return shared;
    },
    // THE link door writes in a transaction: the stub is its own.
    transaction: async (fn: (tx: unknown) => unknown): Promise<unknown> =>
      fn(dbStub),
  };
  return { queue, calls, dbStub };
});

// PARTIAL mock: only `db` is replaced. A total replacement goes dark at
// COLLECTION time the moment the module under test imports one more export
// (`__tripwires__/database-mock-total-ratchet.test.ts` ratchets those down).
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return { ...actual, db: dbStub };
});
// THE link door owes its fact in the write's transaction: the owe and the
// after-commit dispatch are captured here (their suites: links-door.pglite
// and events owed-events.test.ts).
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async (_tx: unknown, fact: { subjectId: string }) => ({
    id: `owed-${fact.subjectId}`,
    at: new Date(0),
    type: "link.owed",
    duplicate: false,
  }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../../utils/domain-mutation.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  recordDomainMutation: async () => null,
}));

// A drop RELEASES the row (L5): the release write runs for real in
// links/__tests__/blocked-by-release.pglite; here it answers the queued rows.
const releases: Array<{ reason: unknown }> = [];
vi.mock("../../links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  releaseLinks: async (
    _tx: unknown,
    _selector: unknown,
    opts: { reason: unknown }
  ) => {
    releases.push({ reason: opts.reason });
    return { rows: queue.shift() ?? [], afterCommit: async () => {} };
  },
}));

import {
  addSessionBlocker,
  removeSessionBlocker,
  getSessionEdges,
  attachSessionEdges,
  openBlockerIds,
} from "../session-blocked-by.js";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

beforeEach(() => {
  queue.length = 0;
  calls.length = 0;
  releases.length = 0;
});

describe("addSessionBlocker (producer)", () => {
  it("refuses a self-blocker without touching the db", async () => {
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: A,
        userId: "u",
      })
    ).toEqual({
      linked: false,
      reason: "self_blocker",
    });
    expect(calls).toHaveLength(0);
  });

  it("DROPS a malformed handle before it can reach Postgres as a 22P02 throw", async () => {
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: "not-a-uuid",
        userId: "u",
      })
    ).toEqual({ linked: false, reason: "not_found" });
    expect(calls).toHaveLength(0);
  });

  it("drops the edge when the owner floor does not return BOTH endpoints", async () => {
    queue.push([{ id: A }]); // only one of the two is owned
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({
      linked: false,
      reason: "not_found",
    });
    expect(calls.some((c) => c.method === "insert")).toBe(false);
  });

  it("writes the edge — idempotently — when both endpoints are owned", async () => {
    queue.push([{ id: A }, { id: B }]);
    queue.push([]); // the cycle walk: B waits on nothing
    queue.push([{ id: "link-1" }]); // the INSERT's own RETURNING
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({
      linked: true,
      inserted: 1,
      // The inserted row's id — what an auto-approve receipt's undo names.
      linkId: "link-1",
    });
    expect(calls.some((c) => c.method === "insert")).toBe(true);
    expect(calls.some((c) => c.method === "onConflictDoNothing")).toBe(true);
    expect(calls.some((c) => c.method === "returning")).toBe(true);
  });

  it("stamps the edge with the BLOCKED session's own workspaceId — from the SAME row the owner floor read, never a caller-supplied one", async () => {
    // R1: one source of truth. The owner-floor query returns each session's
    // own workspaceId; the edge must be stamped with the BLOCKED session's
    // (A's) — not the blocker's (B's), and there is no other input the
    // caller could supply instead (`BlockerEdgeInput` carries no `workspaceId`
    // field at all).
    queue.push([
      { id: A, workspaceId: "ws-blocked" },
      { id: B, workspaceId: "ws-blocker" },
    ]);
    queue.push([]); // the cycle walk
    queue.push([{ id: "link-1" }]);
    await addSessionBlocker({ sessionId: A, blockerSessionId: B, userId: "u" });
    // THE link door inserts a batch: the edge is its one row.
    const insertValues = [
      calls.find((c) => c.method === "values")?.args[0],
    ].flat()[0] as {
      workspaceId: unknown;
    };
    expect(insertValues.workspaceId).toBe("ws-blocked");
  });

  it("reports inserted: 0 for an edge that already existed — never a false write", async () => {
    queue.push([{ id: A }, { id: B }]);
    queue.push([]); // the cycle walk
    queue.push([]); // onConflictDoNothing hit the unique edge: RETURNING is empty
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({ linked: true, inserted: 0 });
  });
});

describe("addSessionBlocker — no cycles (a cycle is a deadlock)", () => {
  const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  // Rules out "only a self edge is refused": B already waits on A, so
  // A --blocked_by--> B would make the two wait on each other.
  it("refuses A blocked_by B when B already waits on A — and writes nothing", async () => {
    queue.push([{ id: A }, { id: B }]); // owner floor
    queue.push([{ toType: "session", toId: A }]); // B --blocked_by--> A
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({ linked: false, reason: "cycle" });
    expect(calls.some((c) => c.method === "insert")).toBe(false);
  });
  // Rules out "only a direct back-edge is a cycle": B → C → A.
  it("refuses a cycle closed through another unit of work", async () => {
    queue.push([{ id: A }, { id: B }]);
    queue.push([{ toType: "session", toId: C }]); // B --blocked_by--> C
    queue.push([{ toType: "session", toId: A }]); // C --blocked_by--> A
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({ linked: false, reason: "cycle" });
    expect(calls.some((c) => c.method === "insert")).toBe(false);
  });
  // The walk must not read as a cycle what is merely a shared prerequisite.
  it("a diamond is not a cycle: B and A both waiting on C is allowed", async () => {
    queue.push([{ id: A }, { id: B }]);
    queue.push([{ toType: "session", toId: C }]); // B --blocked_by--> C
    queue.push([]); // C waits on nothing
    queue.push([{ id: "link-1" }]);
    expect(
      await addSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toMatchObject({ linked: true, inserted: 1 });
  });
});

describe("removeSessionBlocker (producer)", () => {
  it("reports no_edge rather than pretending it removed one", async () => {
    queue.push([{ id: A }, { id: B }]);
    queue.push([]); // nothing released: no live edge
    expect(
      await removeSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({
      removed: false,
      reason: "no_edge",
    });
  });

  it("reports removed when an edge was actually there", async () => {
    queue.push([{ id: A }, { id: B }]);
    queue.push([{ id: "link-1" }]);
    expect(
      await removeSessionBlocker({
        sessionId: A,
        blockerSessionId: B,
        userId: "u",
      })
    ).toEqual({
      removed: true,
    });
    // Released with the default words, never deleted.
    expect(releases).toEqual([{ reason: "Removed (no reason given)" }]);
    expect(calls.filter((c) => c.method === "delete")).toHaveLength(0);
  });
});

describe("getSessionEdges (reader)", () => {
  it("projects BOTH directions from ONE query", async () => {
    // A --blocked_by--> B : A is blockedBy B, and B unblocks A.
    queue.push([{ fromId: A, toId: B }]);
    const map = await getSessionEdges([A, B]);
    expect(map.get(A)).toEqual({ blockedBy: [B], unblocks: [] });
    expect(map.get(B)).toEqual({ blockedBy: [], unblocks: [A] });
    expect(calls.filter((c) => c.method === "select")).toHaveLength(1);
  });

  it("an empty page short-circuits without a query", async () => {
    expect(await getSessionEdges([])).toEqual(new Map());
    expect(calls).toHaveLength(0);
  });
});

describe("attachSessionEdges (the list projection)", () => {
  it("stamps every row, defaulting an edgeless session to two empty arrays", async () => {
    queue.push([{ fromId: A, toId: B }]);
    const rows = await attachSessionEdges([
      { id: A, goal: "blocked" },
      { id: B, goal: "blocker" },
      { id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", goal: "unrelated" },
    ]);
    expect(rows[0]).toEqual({
      id: A,
      goal: "blocked",
      blockedBy: [B],
      unblocks: [],
    });
    expect(rows[1]).toEqual({
      id: B,
      goal: "blocker",
      blockedBy: [],
      unblocks: [A],
    });
    expect(rows[2]!.blockedBy).toEqual([]);
    expect(rows[2]!.unblocks).toEqual([]);
  });
});

describe("openBlockerIds (the derivation — nothing stores blocked-ness)", () => {
  // Query order of the ONE derivation (`readDependencyState`): the session's
  // owner; its outgoing blocked_by edges; `replaces` into them (one hop, none);
  // then the blockers' visibility and status.
  function feed(blockerStatus: string) {
    queue.push([{ userId: "u" }]);
    queue.push([
      {
        fromType: "session",
        fromId: A,
        toType: "session",
        toId: B,
        linkType: "blocked_by",
      },
    ]);
    queue.push([]); // no replacements
    queue.push([{ id: B }]); // visible to the owner
    queue.push([{ id: B, status: blockerStatus }]);
  }

  it("returns the blocker while it is still open", async () => {
    feed("active");
    expect(await openBlockerIds(A)).toEqual([B]);
  });

  it("is empty when every blocker has closed — that is 'unblocked'", async () => {
    feed("closed");
    expect(await openBlockerIds(A)).toEqual([]);
  });

  // FOUNDER DECISION 2026-10-22. Rules out "every terminal blocker settles":
  // a cancelled / failed blocker never delivered, so the dependent is still
  // held (dropped) until it re-plans — and the unblock reactor, which reads
  // exactly this, stays silent.
  it.each(["cancelled", "failed"])(
    "still lists a blocker that ended %s without delivering (dropped)",
    async (status) => {
      feed(status);
      expect(await openBlockerIds(A)).toEqual([B]);
    }
  );

  it("is empty for a session that no longer exists", async () => {
    queue.push([]);
    expect(await openBlockerIds(A)).toEqual([]);
  });
});
