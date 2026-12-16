/**
 * The duplicate door's pending leg and its answer shape, on a stub db (the
 * record leg is driven for real through `entities.create` in
 * `routers/entities/create.duplicate-door.pglite.test.ts`).
 *
 * Rows that rule out a wrong rule:
 *  - an in-flight twin found by a strong atom is a PROPOSAL candidate, never an
 *    entity id to link (ported from the deleted `findPendingSignalMatches`);
 *  - same name, other kind is NOT a twin (same kind only, B2d);
 *  - an entity/create proposal is read too (the old scan saw graphs only);
 *  - a pending op that LINKS an existing record proposes nothing;
 *  - a failed read is `unchecked`, never `clear`.
 */
import { describe, it, expect, vi } from "vitest";
import { sql } from "drizzle-orm";

// The near-twin read (pgvector, its own tests): a test may set its answer.
const nt = vi.hoisted(() => ({
  answer: undefined as unknown,
  asked: [] as Array<Record<string, unknown>>,
  /** The record leg answers "nothing" instead of failing on the stub db. */
  recordsEmpty: false,
}));
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    resolveIdentity: async (...args: unknown[]) =>
      nt.recordsEmpty
        ? { match: null, candidates: [], crossKindCandidates: [] }
        : (actual.resolveIdentity as (...a: unknown[]) => unknown)(...args),
  };
});
vi.mock("./near-twin.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    findNearTwins: async (db: unknown, query: Record<string, unknown>) => {
      nt.asked.push(query);
      return nt.answer === undefined
        ? (actual.findNearTwins as (a: unknown, b: unknown) => unknown)(
            db,
            query
          )
        : nt.answer;
    },
  };
});
import {
  findDuplicateCandidates,
  findPendingIdentityMatches,
  loadOwnPendingCreates,
  mergeDuplicateChecks,
  toDuplicateCheck,
} from "./find-duplicate-candidates.js";

/** Minimal chainable stub matching `db.select().from().where().orderBy().limit()`. */
function stubDb(rows: unknown[] | Error) {
  const limit =
    rows instanceof Error
      ? vi.fn().mockRejectedValue(rows)
      : vi.fn().mockResolvedValue(rows);
  const orderBy = vi.fn().mockReturnValue({ limit });
  const where = vi.fn().mockReturnValue({ orderBy });
  const from = vi.fn().mockReturnValue({ where });
  const select = vi.fn().mockReturnValue({ from });
  return { db: { select } as never, select };
}

const graphRow = {
  id: "prop-graph",
  targetType: "entity",
  proposalType: "capture.graph",
  data: {
    operations: [
      {
        op: "create_entity",
        ref: "e0",
        profileSlug: "person",
        title: "Ada Lovelace",
        properties: { email: "ada@example.com" },
      },
      {
        op: "create_entity",
        ref: "e1",
        profileSlug: "person",
        title: "Linked Larry",
        existingEntityId: "ent-999",
        properties: { email: "larry@example.com" },
      },
    ],
  },
};
const singleRow = {
  id: "prop-single",
  targetType: "entity",
  proposalType: "create",
  data: {
    requestId: "r",
    targetType: "entity",
    changeType: "create",
    data: { id: "minted", profileSlug: "decision", title: "Ship on Monday" },
  },
};

describe("loadOwnPendingCreates", () => {
  it("reads graph ops AND single entity creates; a linking op proposes nothing", async () => {
    const { creates, truncated } = await loadOwnPendingCreates(
      stubDb([graphRow, singleRow]).db,
      "user-1"
    );
    expect(truncated).toBe(false);
    expect(creates.map((c) => [c.proposalId, c.kind, c.nameKey])).toEqual([
      ["prop-graph", "person", "ada lovelace"],
      ["prop-single", "decision", "ship on monday"],
    ]);
  });
});

describe("findPendingIdentityMatches (the resolve-identity lookup)", () => {
  it("returns [] and NEVER queries when no strong signals are supplied", async () => {
    const stub = stubDb([]);
    expect(await findPendingIdentityMatches(stub.db, "user-1", [])).toEqual([]);
    expect(stub.select).not.toHaveBeenCalled();
  });

  it("an in-flight strong-atom twin is a proposalId, never an entityId", async () => {
    const out = await findPendingIdentityMatches(
      stubDb([graphRow]).db,
      "user-1",
      [{ type: "email", value: "ADA@example.com" }]
    );
    expect(out).toEqual([
      {
        proposalId: "prop-graph",
        proposalType: "capture.graph",
        entityRef: "e0",
        entityTitle: "Ada Lovelace",
        profileSlug: "person",
        matchedSignals: [{ type: "email", value: "ada@example.com" }],
      },
    ]);
  });

  it("a linking op never matches, even on its atom", async () => {
    const out = await findPendingIdentityMatches(
      stubDb([graphRow]).db,
      "user-1",
      [{ type: "email", value: "larry@example.com" }]
    );
    expect(out).toEqual([]);
  });
});

describe("findDuplicateCandidates — pending leg (preloaded queue)", () => {
  const recordScope = sql`true`;
  async function entity(
    title: string,
    profileSlug: string,
    signals: Array<{ type: string; value: string }> = []
  ) {
    const pending = await loadOwnPendingCreates(
      stubDb([graphRow, singleRow]).db,
      "user-1"
    );
    // The record leg has no db here: it FAILS, which must read `unchecked`
    // only when nothing else answered.
    return findDuplicateCandidates({} as never, {
      subject: "entity",
      userId: "user-1",
      profileSlug,
      title,
      signals: signals as never,
      recordScope,
      pending,
    });
  }

  it("same kind + same name in the queue is a possible twin (the proposal)", async () => {
    const { check } = await entity("  ship on   MONDAY ", "decision");
    expect(check.status).toBe("possible");
    expect(check.candidates).toEqual([
      expect.objectContaining({
        ref: "proposal",
        id: "prop-single",
        kind: "decision",
        why: "same_name",
      }),
    ]);
  });

  it("same name, OTHER kind is not a twin — and the failed record leg says unchecked", async () => {
    const { check } = await entity("Ship on Monday", "task");
    expect(check.candidates).toEqual([]);
    expect(check.status).toBe("unchecked");
  });

  it("a strong atom on a pending create is a twin even under another name", async () => {
    const { check } = await entity("A. Lovelace", "person", [
      { type: "email", value: "ada@example.com" },
    ]);
    expect(check.candidates).toEqual([
      expect.objectContaining({
        ref: "proposal",
        id: "prop-graph",
        why: "same_identity",
      }),
    ]);
  });

  it("an event is a twin only on the same start: same title on another date is another event", async () => {
    // A recurring event repeats its title once per date (founder, 2026-10-28).
    const eventRow = {
      id: "prop-events",
      targetType: "entity",
      proposalType: "capture.graph",
      data: {
        operations: [
          {
            op: "create_entity",
            ref: "event:laver_20260802",
            profileSlug: "event",
            title: "Laver ses cheveux",
            properties: { startDate: "2026-08-02", isAllDay: true },
          },
        ],
      },
    };
    const pending = await loadOwnPendingCreates(
      stubDb([eventRow]).db,
      "user-1"
    );
    const ask = (properties?: Record<string, unknown>) =>
      findDuplicateCandidates({} as never, {
        subject: "entity",
        userId: "user-1",
        profileSlug: "event",
        title: "Laver ses cheveux",
        signals: [],
        ...(properties ? { properties } : {}),
        recordScope,
        pending,
      });
    const otherDate = await ask({ startDate: "2026-08-09", isAllDay: true });
    expect(otherDate.check.candidates).toEqual([]);
    // Same title + same day is the same event, whatever the time format.
    const sameDay = await ask({ startDate: "2026-08-02T00:00:00.000Z" });
    expect(sameDay.check.candidates).toEqual([
      expect.objectContaining({ ref: "proposal", id: "prop-events" }),
    ]);
    // No start to compare: the name alone, as before.
    const noStart = await ask();
    expect(noStart.check.candidates).toEqual([
      expect.objectContaining({ ref: "proposal", id: "prop-events" }),
    ]);
  });

  it("a pending queue longer than the scan is unchecked, never clear (S11)", async () => {
    // 200 = the scan's cap: the queue may hold the twin past the rows read.
    const full = Array.from({ length: 200 }, (_, i) => ({
      ...singleRow,
      id: `prop-${i}`,
    }));
    const { check } = await findDuplicateCandidates(stubDb(full).db, {
      subject: "playbook",
      userId: "user-1",
      name: "Weekly review",
      workspaceId: null,
    });
    expect(check.status).toBe("unchecked");
    // CONTROL: the same miss under the cap is a real `clear`.
    const { check: under } = await findDuplicateCandidates(
      stubDb(full.slice(0, 199)).db,
      {
        subject: "playbook",
        userId: "user-1",
        name: "Weekly review",
        workspaceId: null,
      }
    );
    expect(under.status).toBe("clear");
  });

  it("a failed pending read is unchecked, never clear", async () => {
    const { check } = await findDuplicateCandidates(
      stubDb(new Error("boom")).db,
      {
        subject: "playbook",
        userId: "user-1",
        name: "Weekly review",
        workspaceId: null,
      }
    );
    expect(check).toEqual({
      status: "unchecked",
      subject: "playbook",
      candidates: [],
    });
  });
});

describe("toDuplicateCheck", () => {
  it("clear only when the door looked and found nothing", () => {
    expect(toDuplicateCheck("entity", [], false).status).toBe("clear");
    expect(toDuplicateCheck("entity", [], true).status).toBe("unchecked");
  });

  it("caps candidates and says so", () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      ref: "record" as const,
      id: `e${i}`,
      kind: "note",
      title: "Same",
      why: "same_name" as const,
    }));
    const check = toDuplicateCheck("entity", many, false);
    expect(check.candidates).toHaveLength(5);
    expect(check.truncated).toBe(true);
  });

  it("a capture graph is capped PER ITEM, so item 6 still shows its twin (B1)", () => {
    const item = (forRef: string, n: number) =>
      toDuplicateCheck(
        "entity",
        Array.from({ length: n }, (_, i) => ({
          ref: "record" as const,
          id: `${forRef}-e${i}`,
          kind: "person",
          title: "Same",
          why: "same_name" as const,
          forRef,
        })),
        false
      );
    const six = mergeDuplicateChecks(
      "entity",
      Array.from({ length: 6 }, (_, i) => item(`p${i + 1}`, 1))
    );
    expect(six.candidates.map((c) => c.forRef)).toEqual([
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
    ]);
    expect(six.truncated).toBeUndefined();
    // An item clipped by its own check still says so after the merge.
    const clipped = mergeDuplicateChecks("entity", [
      item("p1", 7),
      item("p2", 1),
    ]);
    expect(clipped.candidates).toHaveLength(6);
    expect(clipped.truncated).toBe(true);
  });
});

describe("findDuplicateCandidates — near-twin leg (founder decision a74280cf)", () => {
  const recordScope = sql`true`;
  const twin = (id: string, category: string, similarity: number) => ({
    id,
    title: `Finding ${id}`,
    kind: "finding",
    status: category === "done" ? "fixed" : "open",
    statusCategory: category,
    similarity,
    band: similarity >= 0.75 ? "twin" : "possible",
    refusable:
      similarity >= 0.75 && (category === "open" || category === "active"),
    appendValue: null,
  });
  const posture = {
    refuseAt: 0.75,
    adviseAt: 0.7,
    logFrom: 0.65,
    refuseOntoCategories: ["open", "active"],
    bodyChars: 500,
  };
  async function finding(answer: unknown) {
    nt.answer = answer;
    nt.asked = [];
    nt.recordsEmpty = true;
    try {
      return await findDuplicateCandidates({} as never, {
        subject: "entity",
        userId: "user-1",
        profileSlug: "finding",
        title: "A merged PR never closes its finding",
        signals: [],
        properties: { evidence: "session 42" },
        description: "the body",
        recordScope,
        forRef: "f1",
        pending: { creates: [], truncated: false },
      });
    } finally {
      nt.answer = undefined;
      nt.recordsEmpty = false;
    }
  }

  it("an OPEN near-twin is a possible similar_claim twin; a fixed one is advice only", async () => {
    const answer = {
      status: "checked",
      twins: [twin("open-1", "open", 0.93), twin("fixed-1", "done", 0.9)],
      posture,
    };
    const { check, nearTwins } = await finding(answer);
    expect(nt.asked).toEqual([
      expect.objectContaining({
        kind: "finding",
        title: "A merged PR never closes its finding",
        body: "the body",
        recordScope,
      }),
    ]);
    expect(check.candidates).toEqual([
      {
        ref: "record",
        id: "open-1",
        kind: "finding",
        title: "Finding open-1",
        why: "similar_claim",
        similarity: 0.93,
        forRef: "f1",
        forTitle: "A merged PR never closes its finding",
      },
    ]);
    expect(check.status).toBe("possible");
    expect(nearTwins).toBe(answer);
  });

  it("a fixed near-twin, or an open POSSIBLE one, sends nothing to review", async () => {
    const { check } = await finding({
      status: "checked",
      twins: [twin("fixed-1", "done", 0.95), twin("open-2", "open", 0.72)],
      posture,
    });
    expect(check).toEqual({
      status: "clear",
      subject: "entity",
      candidates: [],
    });
  });

  it("a near-twin read that could not look is unchecked, never clear", async () => {
    const { check } = await finding({
      status: "unchecked",
      reason: "embedding_unavailable",
    });
    expect(check.status).toBe("unchecked");
  });

  it("a kind that declares no posture (the leg answers null) adds nothing", async () => {
    nt.recordsEmpty = true;
    nt.answer = null;
    try {
      const answer = await findDuplicateCandidates({} as never, {
        subject: "entity",
        userId: "user-1",
        profileSlug: "task",
        title: "x",
        signals: [],
        recordScope,
        pending: { creates: [], truncated: false },
      });
      expect(answer.check.status).toBe("clear");
      expect("nearTwins" in answer).toBe(false);
    } finally {
      nt.recordsEmpty = false;
      nt.answer = undefined;
    }
  });
});
