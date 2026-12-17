/**
 * THE dependency door — governance, the endpoint floor, and the event emit.
 *
 * The db is a chainable stub (every builder returns one thenable that resolves
 * to the next queued result), so these tests pin WHAT the door does in order:
 * floor → gate → write → event. The SQL of the floor is exercised for real in
 * `link-endpoint-visibility.pglite.test.ts`; the derivation rule in
 * `@synap-core/types` `dependency.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const { queue, inserts, deletes, dbStub } = vi.hoisted(() => {
  const queue: unknown[][] = [];
  const inserts: unknown[] = [];
  const deletes: unknown[] = [];
  // An insert's RETURNING is the row it wrote: the queued result (its id)
  // over the values given, as Postgres returns it.
  let written: Record<string, unknown> | null = null;
  function chain(): Record<string, unknown> {
    const node: Record<string, unknown> = {
      then(resolve: (v: unknown) => unknown) {
        const rows = (queue.shift() ?? []) as Array<Record<string, unknown>>;
        const over = written;
        written = null;
        return Promise.resolve(
          over ? rows.map((r) => ({ ...over, ...r })) : rows
        ).then(resolve);
      },
    };
    for (const m of [
      "select",
      "from",
      "where",
      "limit",
      "innerJoin",
      "onConflictDoNothing",
      "returning",
    ]) {
      node[m] = () => node;
    }
    node.values = (v: unknown) => {
      // THE link door inserts a batch: each row is one insert here.
      const rows = (Array.isArray(v) ? v : [v]) as Array<
        Record<string, unknown>
      >;
      inserts.push(...rows);
      written = rows[0] ?? null;
      return node;
    };
    return node;
  }
  const shared = chain();
  const dbStub: Record<string, unknown> = {
    select: () => shared,
    insert: () => shared,
    delete: () => {
      deletes.push(true);
      return shared;
    },
    // THE link door writes in a transaction: the stub is its own.
    transaction: async (fn: (tx: unknown) => unknown) => fn(dbStub),
  };
  return { queue, inserts, deletes, dbStub };
});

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

const visibility = vi.fn(
  async (_e: unknown, _u: string, _w: unknown) =>
    null as null | { status: 403 | 404; error: string }
);
const oneEnd = vi.fn(
  async (_t: string, _i: string, _u: string, _w: unknown) =>
    null as null | { status: 403 | 404; error: string }
);
vi.mock(
  "../../../routers/hub-protocol/rest/link-endpoint-visibility.js",
  () => ({
    checkLinkEndpointsVisible: (e: unknown, u: string, w: unknown) =>
      visibility(e, u, w),
    checkLinkEndpointVisible: (t: string, i: string, u: string, w: unknown) =>
      oneEnd(t, i, u, w),
  })
);

const writeFloor = vi.fn(async (_db: unknown, _u: string, _row: unknown) => {});
vi.mock("../../../utils/workspace-write-access.js", () => ({
  assertWorkspaceWrite: (db: unknown, u: string, row: unknown) =>
    writeFloor(db, u, row),
}));

const gate = vi.fn(
  async (_o: Record<string, unknown>) =>
    ({
      granted: true,
    }) as Record<string, unknown>
);
vi.mock("../../../utils/permission-check.js", () => ({
  checkPermissionOrPropose: (o: Record<string, unknown>) => gate(o),
}));

const mutations: Array<Record<string, unknown>> = [];
vi.mock("../../../utils/domain-mutation.js", () => ({
  recordDomainMutation: async (o: Record<string, unknown>) => {
    mutations.push(o);
    return null;
  },
}));

// A drop RELEASES a `blocked_by` row (L5): the release write (row lock,
// state move, its transition owed in the outbox) runs for real in
// blocked-by-release.pglite; here it is captured, and answers the queued rows.
const releases: Array<{ selector: unknown; reason: unknown }> = [];
vi.mock("../links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  releaseLinks: async (
    _tx: unknown,
    selector: unknown,
    opts: { reason: unknown }
  ) => {
    releases.push({ selector, reason: opts.reason });
    return {
      rows: (queue.shift() ?? []) as Array<{ id: string }>,
      afterCommit: async () => {},
    };
  },
}));
// Its Wait (R3b): bound and ended for real in blocked-by-release.pglite.
vi.mock("../blocked-by-waits.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  bindBlockedByWait: async () => "bound" as const,
  endBlockedByWaits: async () => 0,
}));

const stamps: Array<Record<string, unknown>> = [];
vi.mock("../../proposals/stamp-materialized.js", () => ({
  stampAutoApprovedCreate: async (o: Record<string, unknown>) => {
    stamps.push(o);
  },
}));

import {
  DROPPED_WITHOUT_REASON_WARNING,
  governedDependencyLink,
  governedRemoveDependencyLink,
  readDependencyState,
  validateDependencyEdge,
  writeRelationAsDependency,
} from "../dependency-links.js";

const U = "user-1";
const AGENT = "agent-1";
const T1 = "aaaaaaaa-0000-4000-8000-000000000001";
const T2 = "aaaaaaaa-0000-4000-8000-000000000002";
const edge = {
  fromType: "entity",
  fromId: T1,
  toType: "track",
  toId: T2,
  linkType: "blocked_by" as const,
};

beforeEach(() => {
  queue.length = 0;
  inserts.length = 0;
  deletes.length = 0;
  mutations.length = 0;
  stamps.length = 0;
  releases.length = 0;
  visibility.mockClear();
  oneEnd.mockClear();
  oneEnd.mockResolvedValue(null);
  writeFloor.mockClear();
  writeFloor.mockResolvedValue(undefined);
  gate.mockClear();
  gate.mockResolvedValue({ granted: true });
  visibility.mockResolvedValue(null);
});

describe("validateDependencyEdge — the endpoint floor", () => {
  it("refuses a non-work endpoint kind before reading anything", async () => {
    const r = await validateDependencyEdge(
      { ...edge, fromType: "playbook" },
      U
    );
    expect(r).toMatchObject({
      ok: false,
      reason: "invalid_pair",
      httpStatus: 400,
    });
    expect(visibility).not.toHaveBeenCalled();
  });
  it("refuses a self edge", async () => {
    const r = await validateDependencyEdge(
      { ...edge, toType: "entity", toId: T1 },
      U
    );
    expect(r).toMatchObject({ ok: false, reason: "self_edge" });
  });
  it("an invisible endpoint gets the floor's refusal verbatim", async () => {
    visibility.mockResolvedValueOnce({ status: 404, error: "Track not found" });
    const r = await validateDependencyEdge(edge, U);
    expect(r).toMatchObject({
      ok: false,
      httpStatus: 404,
      error: "Track not found",
    });
  });
  // Rules out "only the session door refuses a cycle": the track already
  // waits (through another entity) on the task, so task --blocked_by--> track
  // would deadlock the two — refused at the generic floor, before governance.
  it("refuses a create that would close a CYCLE across kinds, and files nothing", async () => {
    queue.push([{ w: "ws-1" }]); // from-end home
    queue.push([{ toType: "entity", toId: "e-mid" }]); // track --blocked_by--> e-mid
    queue.push([{ toType: "entity", toId: T1 }]); // e-mid --blocked_by--> task
    const r = await governedDependencyLink({ edge, userId: U, door: "test" });
    expect(r).toMatchObject({
      status: "refused",
      reason: "cycle",
      httpStatus: 400,
    });
    expect(gate).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });
  it("stamps the BLOCKED (from) end's own workspace", async () => {
    queue.push([{ w: "ws-of-the-task" }]);
    expect(await validateDependencyEdge(edge, U)).toEqual({
      ok: true,
      workspaceId: "ws-of-the-task",
    });
  });
  it("S4: seeing the blocked end is not enough — it must be WRITABLE (403, nothing written)", async () => {
    queue.push([{ w: "ws-read-only", o: "someone-else" }]);
    writeFloor.mockRejectedValueOnce(
      new Error("You are not a member of this resource's workspace.")
    );
    const r = await governedDependencyLink({ edge, userId: U, door: "test" });
    expect(r).toMatchObject({
      status: "refused",
      reason: "forbidden",
      httpStatus: 403,
    });
    expect(writeFloor.mock.calls[0]![2]).toEqual({
      workspaceId: "ws-read-only",
      ownerId: "someone-else",
    });
    expect(gate).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });
  it("M1: removing floors ONLY the blocked end — a blocker the owner cannot see can still be dropped", async () => {
    visibility.mockResolvedValue({ status: 404, error: "Track not found" });
    queue.push([{ w: "ws-1", o: U }]); // from-end home
    queue.push([{ id: "link-1", workspaceId: "ws-1" }]); // the released row
    const r = await governedRemoveDependencyLink({
      edge,
      userId: U,
      door: "test",
    });
    // No reason given: released all the same, and said so (D6).
    expect(r).toEqual({
      status: "removed",
      removed: 1,
      warning: DROPPED_WITHOUT_REASON_WARNING,
    });
    expect(visibility).not.toHaveBeenCalled();
    expect(oneEnd).toHaveBeenCalledWith("entity", T1, U, null);
  });
  it("M1: creating still floors BOTH ends (no dependency on what you cannot see)", async () => {
    visibility.mockResolvedValueOnce({ status: 404, error: "Track not found" });
    const r = await governedDependencyLink({ edge, userId: U, door: "test" });
    expect(r).toMatchObject({ status: "refused", httpStatus: 404 });
    expect(inserts).toHaveLength(0);
  });
});

describe("governedDependencyLink — governance + event", () => {
  it("an AGENT write that governance defers files a proposal and writes NOTHING", async () => {
    queue.push([{ w: "ws-1" }]);
    gate.mockResolvedValueOnce({
      granted: false,
      proposalId: "prop-1",
      reviewPath: "/p/prop-1",
    });
    const r = await governedDependencyLink({
      edge,
      userId: U,
      agentUserId: AGENT,
      door: "test",
    });
    expect(r).toMatchObject({ status: "proposed", proposalId: "prop-1" });
    expect(gate.mock.calls[0]![0]).toMatchObject({
      userId: U,
      agentUserId: AGENT,
      workspaceId: "ws-1",
      subjectType: "link",
      action: "create",
      data: { linkType: "blocked_by", fromType: "entity", toType: "track" },
    });
    expect(inserts).toHaveLength(0);
    expect(mutations).toHaveLength(0);
  });

  it("a granted write inserts ONE edge, emits link.create (reachability), and stamps the undo receipt", async () => {
    queue.push([{ w: "ws-1" }]); // from-end workspace
    queue.push([]); // the cycle walk: the blocker waits on nothing
    queue.push([{ id: "link-9" }]); // insert … returning
    gate.mockResolvedValueOnce({
      granted: true,
      autoApprovedProposalId: "rcpt-1",
    });
    const r = await governedDependencyLink({
      edge,
      userId: U,
      agentUserId: AGENT,
      door: "test",
    });
    expect(r).toEqual({ status: "created", linkId: "link-9", inserted: 1 });
    expect(inserts).toEqual([
      expect.objectContaining({
        workspaceId: "ws-1",
        fromType: "entity",
        fromId: T1,
        toType: "track",
        toId: T2,
        linkType: "blocked_by",
        createdBy: U,
      }),
    ]);
    expect(mutations).toEqual([
      expect.objectContaining({
        subjectType: "link",
        action: "create",
        subjectId: "link-9",
        userId: U,
        workspaceId: "ws-1",
        agentUserId: AGENT,
        proposalId: "rcpt-1",
        data: {
          linkType: "blocked_by",
          fromType: "entity",
          fromId: T1,
          toType: "track",
          toId: T2,
        },
      }),
    ]);
    expect(stamps[0]).toMatchObject({
      receiptId: "rcpt-1",
      record: { linkIds: ["link-9"] },
    });
  });

  it("an already-existing edge emits NO event (nothing happened)", async () => {
    queue.push([{ w: "ws-1" }]);
    queue.push([]); // the cycle walk: the blocker waits on nothing
    queue.push([]); // conflict: nothing returned
    queue.push([{ id: "old-link" }]); // existing lookup
    const r = await governedDependencyLink({ edge, userId: U, door: "test" });
    expect(r).toEqual({ status: "exists", linkId: "old-link", inserted: 0 });
    expect(mutations).toHaveLength(0);
  });

  it("an approved re-entry skips the gate but stamps the approval on the event", async () => {
    queue.push([{ w: "ws-1" }]);
    queue.push([]); // the cycle walk: the blocker waits on nothing
    queue.push([{ id: "link-2" }]);
    await governedDependencyLink({
      edge,
      userId: U,
      agentUserId: AGENT,
      approvedProposalId: "prop-7",
      door: "test",
    });
    expect(gate).not.toHaveBeenCalled();
    expect(mutations[0]).toMatchObject({
      proposalId: "prop-7",
      agentUserId: AGENT,
    });
  });

  it("a removal RELEASES the edge with its reason, never a delete (L5)", async () => {
    queue.push([{ w: "ws-1" }]);
    queue.push([{ id: "link-3", workspaceId: "ws-1" }]); // the released row
    const r = await governedRemoveDependencyLink({
      edge,
      userId: U,
      door: "test",
    });
    // No reason given: released all the same, and said so (D6).
    expect(r).toEqual({
      status: "removed",
      removed: 1,
      warning: DROPPED_WITHOUT_REASON_WARNING,
    });
    expect(gate.mock.calls[0]![0]).toMatchObject({ action: "delete" });
    expect(releases).toEqual([
      { selector: { edge }, reason: "Removed (no reason given)" },
    ]);
    expect(deletes).toHaveLength(0);
  });
});

describe("serves — the work edge through the same door", () => {
  const S = "aaaaaaaa-0000-4000-8000-000000000005";
  const serves = {
    fromType: "session",
    fromId: S,
    toType: "track",
    toId: T2,
    linkType: "serves" as const,
  };
  const criteria = [
    { key: "ship", statement: "It ships", check: { kind: "human" } },
    { key: "docs", statement: "It is documented", check: { kind: "human" } },
  ];

  it("session → goal naming a real criterion: written, the key in metadata and in the proposal", async () => {
    queue.push([{ w: "ws-1", o: U }]); // from-end home
    queue.push([{ criteria }]); // the goal's criteria
    queue.push([{ id: "link-s" }]); // insert … returning
    const r = await governedDependencyLink({
      edge: serves,
      metadata: { criterionKey: "ship" },
      userId: U,
      door: "test",
    });
    expect(r).toEqual({ status: "created", linkId: "link-s", inserted: 1 });
    expect(inserts[0]).toMatchObject({
      fromType: "session",
      toType: "track",
      linkType: "serves",
      workspaceId: "ws-1",
      metadata: { criterionKey: "ship" },
    });
    expect(gate.mock.calls[0]![0]).toMatchObject({
      data: { linkType: "serves", metadata: { criterionKey: "ship" } },
    });
  });

  it("a criterion key the goal does not have is refused before governance", async () => {
    queue.push([{ w: "ws-1", o: U }]);
    queue.push([{ criteria }]);
    const r = await governedDependencyLink({
      edge: serves,
      metadata: { criterionKey: "nope" },
      userId: U,
      door: "test",
    });
    expect(r).toMatchObject({
      status: "refused",
      reason: "invalid_pair",
      httpStatus: 400,
      error: 'The goal has no criterion with the key "nope".',
    });
    expect(gate).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });

  it("an entity cannot serve a goal (nothing read)", async () => {
    const r = await validateDependencyEdge(
      { ...serves, fromType: "entity", fromId: T1 },
      U
    );
    expect(r).toMatchObject({
      ok: false,
      reason: "invalid_pair",
      httpStatus: 400,
    });
    expect(visibility).not.toHaveBeenCalled();
  });

  it("a goal cannot serve a session", async () => {
    const r = await validateDependencyEdge(
      { ...serves, fromType: "track", fromId: T1, toType: "session", toId: S },
      U
    );
    expect(r).toMatchObject({ ok: false, reason: "invalid_pair" });
  });

  it("a goal → goal edge that would loop the goal tree is refused", async () => {
    queue.push([{ w: "ws-1", o: U }]); // from-end home
    queue.push([{ toType: "track", toId: T1 }]); // T2 --serves--> T1 already
    const r = await governedDependencyLink({
      edge: { ...serves, fromType: "track", fromId: T1 },
      userId: U,
      door: "test",
    });
    expect(r).toMatchObject({
      status: "refused",
      reason: "cycle",
      httpStatus: 400,
    });
    expect(gate).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });

  it("a goal → goal edge cannot name a criterion (only a session does)", async () => {
    queue.push([{ w: "ws-1", o: U }]);
    const r = await validateDependencyEdge(
      { ...serves, fromType: "track", fromId: T1 },
      U,
      null,
      "create",
      { criterionKey: "ship" }
    );
    expect(r).toMatchObject({ ok: false, reason: "invalid_pair" });
  });

  it("a goal cannot serve itself", async () => {
    const r = await validateDependencyEdge(
      { ...serves, fromType: "track", fromId: T2 },
      U
    );
    expect(r).toMatchObject({
      ok: false,
      reason: "self_edge",
      httpStatus: 400,
      error: "A goal cannot serve itself.",
    });
  });
});

describe("writeRelationAsDependency — the relation doors' mapping", () => {
  it("A blocks B lands as B --blocked_by--> A, tagged with the requested slug", async () => {
    queue.push([{ w: "ws-1" }]);
    queue.push([]); // the cycle walk: the blocker waits on nothing
    queue.push([{ id: "link-5" }]);
    const r = await writeRelationAsDependency({
      type: "blocks",
      sourceEntityId: T1,
      targetEntityId: T2,
      userId: U,
    });
    expect(r).toEqual({
      id: "link-5",
      status: "created",
      storedAs: "link",
      inserted: 1,
    });
    expect(inserts[0]).toMatchObject({
      fromType: "entity",
      fromId: T2,
      toType: "entity",
      toId: T1,
      linkType: "blocked_by",
      metadata: { relationType: "blocks" },
    });
  });
  it("any other slug is left to the relation door (null, nothing read)", async () => {
    expect(
      await writeRelationAsDependency({
        type: "relates_to",
        sourceEntityId: T1,
        targetEntityId: T2,
        userId: U,
      })
    ).toBeNull();
    expect(visibility).not.toHaveBeenCalled();
  });
  it("a refused endpoint THROWS (never a silent skip)", async () => {
    visibility.mockResolvedValueOnce({
      status: 404,
      error: "Entity not found",
    });
    await expect(
      writeRelationAsDependency({
        type: "depends_on",
        sourceEntityId: T1,
        targetEntityId: T2,
        userId: U,
      })
    ).rejects.toThrow(/Entity not found/);
  });
});

/**
 * The entity half of the read seam: the blocker's outcome comes from the
 * kind's LIFECYCLE COLUMNS (0319 — `status` + its fixed `statusCategory`),
 * not from the free `properties.status`. Each fixture's property value says
 * the opposite of its category, so a reader that still looked at the
 * property alone would fail both rows.
 */
describe("readDependencyState — an entity blocker's lifecycle category decides", () => {
  const W = "aaaaaaaa-0000-4000-8000-0000000000aa";
  const E = "aaaaaaaa-0000-4000-8000-0000000000ee";
  function feed(row: Record<string, unknown>) {
    queue.push([
      {
        fromType: "session",
        fromId: W,
        toType: "entity",
        toId: E,
        linkType: "blocked_by",
      },
    ]); // declared blocked_by
    queue.push([]); // replaces hop: none
    queue.push([{ id: E }]); // the reader may see it
    queue.push([{ id: E, title: "Pricing deal", deletedAt: null, ...row }]); // its row
  }

  it("category `lost` ⇒ still held, marked dropped (property reads in progress)", async () => {
    feed({
      status: "rejected",
      statusCategory: "lost",
      properties: { status: "in_progress" },
    });
    const state = await readDependencyState({ kind: "session", id: W }, U);
    expect(state.openBlockers).toEqual([
      {
        kind: "entity",
        id: E,
        hidden: false,
        dropped: true,
        status: "rejected",
        title: "Pricing deal",
      },
    ]);
  });

  it("category `done` ⇒ delivered, clears (property reads in progress)", async () => {
    feed({
      status: "published",
      statusCategory: "done",
      properties: { status: "in_progress" },
    });
    const state = await readDependencyState({ kind: "session", id: W }, U);
    expect(state.blocked).toBe(false);
  });
});

describe("decision arms (P5) — an option on the wait, through the same door", () => {
  const S = "aaaaaaaa-0000-4000-8000-0000000000a5";
  const D = "aaaaaaaa-0000-4000-8000-0000000000d5";
  const arm = {
    fromType: "session",
    fromId: S,
    toType: "entity",
    toId: D,
    linkType: "blocked_by" as const,
  };
  const options = {
    decisionOptions: [
      { label: "Raise", value: "raise" },
      { label: "Bootstrap" },
    ],
  };

  it("an option the decision lists is written on the edge and rides the proposal", async () => {
    queue.push([{ w: "ws-1", o: U }]); // from-end home
    queue.push([]); // the cycle walk
    queue.push([{ type: "decision", properties: options }]); // the decision
    queue.push([{ id: "link-arm" }]); // insert … returning
    const r = await governedDependencyLink({
      edge: arm,
      metadata: { option: "Bootstrap" },
      userId: U,
      door: "test",
    });
    expect(r).toEqual({ status: "created", linkId: "link-arm", inserted: 1 });
    expect(inserts[0]).toMatchObject({ metadata: { option: "Bootstrap" } });
    expect(gate.mock.calls[0]![0]).toMatchObject({
      data: { linkType: "blocked_by", metadata: { option: "Bootstrap" } },
    });
  });

  it("an option the decision does not list is refused before governance, naming its options", async () => {
    queue.push([{ w: "ws-1", o: U }]);
    queue.push([]);
    queue.push([{ type: "decision", properties: options }]);
    const r = await governedDependencyLink({
      edge: arm,
      metadata: { option: "sell" },
      userId: U,
      door: "test",
    });
    expect(r).toMatchObject({
      status: "refused",
      reason: "invalid_pair",
      error:
        '"sell" is not an option of this decision. Its options: "raise", "Bootstrap".',
    });
    expect(gate).not.toHaveBeenCalled();
    expect(inserts).toHaveLength(0);
  });

  it("an option on a wait that is not a decision, or on a decision with no options, is refused", async () => {
    queue.push([{ w: "ws-1", o: U }]);
    queue.push([]);
    queue.push([{ type: "task", properties: options }]);
    expect(
      await governedDependencyLink({
        edge: arm,
        metadata: { option: "raise" },
        userId: U,
        door: "test",
      })
    ).toMatchObject({ status: "refused", reason: "invalid_pair" });

    queue.push([{ w: "ws-1", o: U }]);
    queue.push([]);
    queue.push([{ type: "decision", properties: {} }]);
    expect(
      await governedDependencyLink({
        edge: arm,
        metadata: { option: "raise" },
        userId: U,
        door: "test",
      })
    ).toMatchObject({
      status: "refused",
      error:
        "This decision lists no options (decisionOptions): give it its options, then name one.",
    });
    expect(inserts).toHaveLength(0);
  });

  it("readDependencyState: the arm NOT chosen holds (not taken); the arm chosen clears", async () => {
    const feed = (option: string) => {
      queue.push([
        {
          fromType: "session",
          fromId: S,
          toType: "entity",
          toId: D,
          linkType: "blocked_by",
          metadata: { option },
        },
      ]);
      queue.push([]); // replaces hop
      queue.push([{ id: D }]); // visible
      queue.push([
        {
          id: D,
          title: "Raise or bootstrap",
          status: "accepted",
          statusCategory: "done",
          properties: { ...options, chosenOption: "raise" },
          deletedAt: null,
        },
      ]);
    };
    feed("Bootstrap");
    const notTaken = await readDependencyState({ kind: "session", id: S }, U);
    expect(notTaken.openBlockers).toEqual([
      expect.objectContaining({ id: D, dropped: true, notTaken: true }),
    ]);
    feed("raise");
    const taken = await readDependencyState({ kind: "session", id: S }, U);
    expect(taken.blocked).toBe(false);
  });
});
