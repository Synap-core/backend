/**
 * An agent's OWN PENDING whiteboard pieces (founder, 28 Dec 2026): it may move,
 * resize, edit or remove them without a proposal each time. Driven through
 * `placeOnBoard` and the REAL governance gate on PGlite, as an AI-preset key.
 * The board is a plain object the faked bridge writes with the REAL
 * `planBoardApply`, as the realtime server does under the room's lock.
 *
 * THREATS: what a prompt-injected agent could try, and the test that stops it.
 *  1. Change or remove a piece the person kept, alone or beside its own
 *     → "a mixed call goes to review whole".
 *  2. Move its own section to drag a kept piece along, or remove its own piece
 *     to cut a kept arrow → "a section holding a kept piece", "a kept arrow".
 *  3. Pass another agent's, or another person's, pending piece as its own
 *     → "another agent's pending piece".
 *  4. Say in the request that a piece is its own, keep its own piece, or forge
 *     a mark → "marks sent in the request" (the board alone is read).
 *  5. Make its piece read as another record's card → "a card's title".
 *  6. Race the person's Keep → "kept between the check and the write".
 *  7. Use the lane where its person, its key or its limit says no → "a person's
 *     stricter rule", "a key of another space", "the daily ceiling",
 *     "a read-only board".
 *  8. Hide what it did → "one receipt, undoable".
 *
 * Faked: the board's room, the bridge (`fetch`), delivery side effects. The
 * lock itself: `realtime/src/__tests__/whiteboard-apply.test.ts`. Not seen
 * here: a running realtime server, two browsers.
 */
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    board: {} as Record<string, any>,
    access: "edit" as "edit" | "read",
    applies: [] as Array<Record<string, any>>,
    /** What happens on the board after the door read it, before the write. */
    beforeWrite: null as null | (() => void),
    /** An older realtime server: it does not know `own`. */
    oldServer: false,
    /** One that knows `own`, and not a piece that changes section (`move`). */
    noMoves: false,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

const OWNER = randomUUID();
const AGENT = randomUUID();
const OTHER_AGENT = randomUUID();
const SPACE = randomUUID();
const VIEW = randomUUID();
const DOC = randomUUID();

vi.mock("./read-board-scene.js", async (orig) => ({
  ...(await orig<typeof import("./read-board-scene.js")>()),
  resolveBoardView: async () => ({
    view: {
      id: VIEW,
      type: "whiteboard",
      workspaceId: SPACE,
      documentId: DOC,
      yjsRoomId: null,
    },
    documentId: DOC,
    roomId: `whiteboard-${DOC}`,
    access: h.access,
  }),
  loadBoardRecords: async () => ({
    records: structuredClone(h.board),
    source: "live",
    asOf: new Date().toISOString(),
  }),
}));
vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
  if (!String(url).endsWith("/apply"))
    return new Response("{}", { status: 200 });
  const body = JSON.parse(init?.body ?? "{}");
  h.applies.push(body);
  h.beforeWrite?.();
  if (h.oldServer) {
    delete body.own;
    if (!body.put && !body.patch && !body.remove)
      return Response.json(
        { error: "Nothing to apply.", reason: "bad_request" },
        { status: 400 }
      );
  }
  if (h.noMoves) {
    delete body.move;
    if (body.own) delete body.own.move;
  }
  const moves = [...(body.move ?? []), ...(body.own?.move ?? [])];
  const { planBoardApply, BoardApplyError } =
    await import("@synap-core/types/whiteboard");
  try {
    const plan = planBoardApply(h.board, { ...body, create: body.put });
    for (const r of plan.put) h.board[r.id] = r;
    for (const id of plan.delete) delete h.board[id];
    return Response.json({
      roomId: `whiteboard-${DOC}`,
      applied: true,
      target: "live",
      put: plan.created.length,
      patched: plan.put.length,
      removed: plan.delete.length,
      skipped: plan.skipped,
      ...(moves.length > 0 ? { moved: moves.length } : {}),
      undo: plan.undo,
      restored: plan.restored,
      left: plan.left,
    });
  } catch (err) {
    if (!(err instanceof BoardApplyError)) throw err;
    return Response.json(
      { error: err.message, reason: err.reason },
      { status: 409 }
    );
  }
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  grantOfScope,
  runWithActingAgent,
  runWithGrant,
  setPodClassDefault,
} from "@synap/database";
import { REVERSIBLE_CLASS_PATTERN } from "@synap/governance-policy";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import { pgliteTableDdl } from "../../__tests__/pglite-ddl.js";
import {
  planProposalRevert,
  revertableForRow,
} from "../../routers/proposals/revert.js";
import { placeOnBoard } from "./place-on-board.js";
import { undoBoardPieces } from "./undo-own-pending.js";

const PERMISSIONS = [
  ...GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!.grant
    .permissions,
];
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

type Request = Parameters<typeof placeOnBoard>[0]["request"];
/** The place door, as the key-auth doors run it for the agent. */
const door = (request: Request, workspaceIds?: string[]) =>
  runWithGrant(
    grantOfScope({
      permissions: PERMISSIONS,
      ...(workspaceIds ? { workspaceIds } : {}),
    }),
    () =>
      runWithActingAgent(AGENT, () =>
        placeOnBoard({
          viewId: VIEW,
          userId: OWNER,
          agentUserId: AGENT,
          request,
        })
      )
  );

const MINE = { userId: OWNER, agentUserId: AGENT };
const piece = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  typeName: "shape",
  type: "sticky",
  parentId: "page:page",
  index: "a1",
  x: 0,
  y: 0,
  props: { w: 240, h: 160, content: "Draft" },
  meta: { pending: true, placedBy: MINE, placedAt: "2026-12-28T00:00:00Z" },
  ...over,
});
const KEPT = { meta: { placedBy: MINE, placedAt: "2026-12-28T00:00:00Z" } };

const receipts = async () =>
  (
    await q<{
      id: string;
      status: string;
      target_type: string;
      target_id: string;
      proposal_type: string;
      agent_user_id: string;
      data: Record<string, any>;
    }>(
      `select id, status, target_type, target_id, proposal_type, agent_user_id, data
         from proposals where target_type = 'whiteboard' order by created_at`
    )
  ).rows;
const rule = (pattern: string, verdict: "propose" | "deny") =>
  q(
    `insert into governance_rules (id, principal_kind, scope_kind, target_kind, target_pattern, verdict, created_by)
     values ($1, 'any', 'pod', 'action', $2, $3, $4)`,
    [randomUUID(), pattern, verdict, OWNER]
  );

beforeAll(async () => {
  await h.init();
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  const byName = new Map(tables.map((t) => [getTableConfig(t).name, t]));
  for (const t of byName.values()) await h.client!.exec(pgliteTableDdl(t));
  await q(`insert into users (id, email, user_type) values ($1, $2, 'human')`, [
    OWNER,
    "owner@x.test",
  ]);
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [AGENT, "agent@x.test", OWNER]
  );
  await q(
    `insert into workspaces (id, name, owner_id, provisioning_status, settings) values ($1,'Space',$2,'ready','{}'::jsonb)`,
    [SPACE, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), SPACE, OWNER]
  );
  // The default every pod is seeded with: easily reversible writes act.
  await setPodClassDefault(h.db as never, {
    pattern: REVERSIBLE_CLASS_PATTERN,
    enabled: true,
    userId: OWNER,
  });
}, 120_000);

beforeEach(async () => {
  h.applies = [];
  h.beforeWrite = null;
  h.oldServer = false;
  h.noMoves = false;
  h.access = "edit";
  h.board = {
    "page:page": { id: "page:page", typeName: "page", name: "1", index: "a1" },
    "shape:a": piece("shape:a"),
    "shape:b": piece("shape:b"),
    "shape:kept": piece("shape:kept", KEPT),
  };
  await q(`delete from proposals`);
});
afterEach(async () => {
  await q(`delete from governance_rules where target_kind = 'action'
             and target_pattern like 'whiteboard.%'`);
  await q(`delete from governance_ceilings`);
});

/** Nothing written, everything filed for the person. */
async function expectReviewed(request: Request, workspaceIds?: string[]) {
  const before = structuredClone(h.board);
  const result = await door(request, workspaceIds);
  for (const part of [result.updated, result.removed])
    if (part) expect(part.status).toBe("proposed");
  expect(h.applies).toHaveLength(0);
  expect(h.board).toEqual(before);
  for (const row of await receipts()) expect(row.status).toBe("pending");
  return result;
}

describe("my own pending pieces", () => {
  // Reverting line (update): place-on-board `const lane = await ownGate(gate)`.
  // Reverting line (remove): permission-check `action: "place"` in judgedWriteOf.
  it("move, edit and remove apply at once, and stay pending with their marks", async () => {
    const marks = structuredClone(h.board["shape:a"].meta);
    const result = await door({
      update: [
        { shapeId: "shape:a", x: 50, w: 300, props: { content: "Better" } },
      ],
      remove: ["shape:b"],
    });
    expect(result.updated).toMatchObject({ status: "applied" });
    expect(result.removed).toMatchObject({ status: "applied" });
    expect(result.warnings).toBeUndefined();
    expect(h.board["shape:a"]).toMatchObject({
      x: 50,
      props: { w: 300, content: "Better" },
    });
    // Its marks stand, beside how the agent left it (`asWritten`).
    expect(h.board["shape:a"].meta).toMatchObject(marks);
    expect(h.board["shape:b"]).toBeUndefined();
    expect(h.applies).toHaveLength(1);
  });

  // Reverting line: place-on-board `await stampOwnUndo(…)`; revert.ts
  // `return { kind: "restore-board-pieces", record }`.
  it("one receipt, undoable: who, what, and the board put back", async () => {
    const start = structuredClone(h.board);
    await door({
      update: [{ shapeId: "shape:a", x: 50 }],
      remove: ["shape:b"],
    });
    const rows = await receipts();
    expect(rows.map((r) => r.proposal_type).sort()).toEqual([
      "whiteboard.delete_shapes",
      "whiteboard.update_shapes",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        status: "auto_approved",
        agent_user_id: AGENT,
      });
      const applied = {
        status: row.status,
        targetType: row.target_type,
        targetId: row.target_id,
        proposalType: row.proposal_type,
        data: row.data,
      };
      expect(revertableForRow(applied)).toBe(true);
      const plan = planProposalRevert(applied);
      if (plan.kind !== "restore-board-pieces") throw new Error(plan.kind);
      const undone = await undoBoardPieces({
        record: plan.record,
        userId: OWNER,
      });
      expect(undone.left).toEqual([]);
    }
    expect(h.board).toEqual(start);
  });
});

describe("anything else goes to review, whole", () => {
  // Reverting line: place-on-board `blockers.length === 0` in `isOwn`.
  it("a mixed call goes to review whole, and says which piece caused it", async () => {
    const result = await expectReviewed({
      update: [
        { shapeId: "shape:a", x: 5 },
        { shapeId: "shape:kept", x: 5 },
      ],
      remove: ["shape:b"],
    });
    expect(result.warnings?.join(" ")).toContain("shape:kept");
    expect(result.warnings?.join(" ")).not.toContain("shape:a ");
  });

  // Reverting line: own-pending `blockers.set(id, "changed")`; place-on-board
  // `b.reason === "changed"` (the words).
  it("its own piece the person moved: reviewed, said why, and it still waits for them", async () => {
    await door({ update: [{ shapeId: "shape:a", x: 50 }] });
    h.applies = [];
    await q(`delete from proposals`);
    h.board["shape:a"] = { ...h.board["shape:a"], x: 700 };
    const result = await expectReviewed({
      update: [{ shapeId: "shape:a", x: 50 }],
    });
    expect(result.warnings?.join(" ")).toContain(
      "shape:a (the person moved or changed it)"
    );
    expect(h.board["shape:a"]).toMatchObject({
      x: 700,
      meta: { pending: true },
    });
  });

  // Reverting line: own-pending `new Set(shapeDescendantIds(current, named))`.
  it("a section holding a kept piece is not moved", async () => {
    h.board["shape:section"] = piece("shape:section", { type: "frame" });
    h.board["shape:kept"].parentId = "shape:section";
    const result = await expectReviewed({
      update: [{ shapeId: "shape:section", x: 900 }],
    });
    expect(result.warnings?.join(" ")).toContain("shape:kept");
  });

  // Reverting line: own-pending's loop over the bindings.
  it("a kept arrow does not lose the piece it points at", async () => {
    h.board["shape:arrow"] = piece("shape:arrow", { type: "arrow", ...KEPT });
    h.board["binding:1"] = {
      id: "binding:1",
      typeName: "binding",
      type: "arrow",
      fromId: "shape:arrow",
      toId: "shape:a",
    };
    await expectReviewed({ remove: ["shape:a"] });
  });

  // Reverting line: own-pending `!samePlacer(readPlacedBy(shape), change.by)`.
  it("another agent's pending piece", async () => {
    h.board["shape:a"].meta.placedBy = {
      userId: OWNER,
      agentUserId: OTHER_AGENT,
    };
    await expectReviewed({ update: [{ shapeId: "shape:a", x: 5 }] });
  });

  // Reverting line: own-pending `if ("meta" in patch) return true`.
  it("marks sent in the request claim nothing and keep nothing", async () => {
    await expectReviewed({
      update: [
        {
          shapeId: "shape:kept",
          x: 5,
          meta: { pending: true, placedBy: MINE },
        },
      ],
    } as never);
    await expectReviewed({
      update: [{ shapeId: "shape:a", meta: { pending: false } }],
    } as never);
  });

  // Reverting line: own-pending `CARD_TYPES.has(shape.type) ? …`.
  it("a card's title: only its box changes at once", async () => {
    h.board["shape:a"] = piece("shape:a", {
      type: "entityCard",
      props: { w: 280, h: 120, entityId: randomUUID(), title: "Acme" },
    });
    await expectReviewed({
      update: [{ shapeId: "shape:a", props: { title: "Another" } }],
    });
    const resized = await door({ update: [{ shapeId: "shape:a", w: 400 }] });
    expect(resized.updated).toMatchObject({ status: "applied" });
  });
});

describe("the check and the write see one board", () => {
  // Reverting line: apply.ts, the `if (ops.own)` block that throws (or sending
  // the change as `patch` instead of `own` in place-on-board).
  it("kept between the check and the write: nothing is touched, no receipt says applied", async () => {
    h.beforeWrite = () => {
      h.board["shape:b"] = { ...h.board["shape:b"], ...KEPT };
    };
    await expect(
      door({
        update: [{ shapeId: "shape:a", x: 50 }],
        remove: ["shape:b"],
      })
    ).rejects.toMatchObject({ reason: "not_own_pending", status: 409 });
    expect(h.board["shape:a"].x).toBe(0);
    expect(h.board["shape:b"].meta.pending).toBeUndefined();
    // Reverting line: place-on-board `await failOwnReceipts(ownReceipts, err)`.
    const rows = await receipts();
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.status).toBe("approval_failed");
  });

  // Reverting line: sending the change as `own` (a field an older server drops).
  it("a realtime server that does not know the rule changes nothing", async () => {
    h.oldServer = true;
    await expect(
      door({ update: [{ shapeId: "shape:a", x: 50 }] })
    ).rejects.toMatchObject({ reason: "bad_request" });
    expect(h.board["shape:a"].x).toBe(0);
  });
});

describe("arranging: pieces already there go in sections", () => {
  const intoNew = (pieces: string[]): Request => ({
    resources: [{ kind: "section", title: "Ideas", ref: "s" }],
    arrange: [{ section: "ref:s", pieces }],
  });

  // Reverting line: place-on-board `arranged?.changes ??` in `update`.
  it("my own pending pieces go in a new section at once, undoable", async () => {
    const start = structuredClone(h.board);
    const result = await door(intoNew(["shape:b", "shape:a"]));
    expect(result.created).toMatchObject({ status: "applied" });
    expect(result.updated).toMatchObject({ status: "applied" });
    expect(h.applies).toHaveLength(1);
    const [section] = (result.created as { shapeIds: string[] }).shapeIds;
    expect(h.board["shape:b"]).toMatchObject({ parentId: section, x: 24 });
    expect(h.board["shape:a"]).toMatchObject({ parentId: section, x: 296 });
    expect(h.board[section].props).toMatchObject({ w: 560, h: 208 });
    expect(h.board["shape:kept"]).toEqual(start["shape:kept"]);
    expect(result.layout).toMatchObject({ status: "ok" });

    const moved = (await receipts()).find((r) =>
      r.proposal_type.endsWith("update_shapes")
    )!;
    const undo = planProposalRevert({
      status: moved.status,
      targetType: moved.target_type,
      targetId: moved.target_id,
      proposalType: moved.proposal_type,
      data: moved.data,
    });
    if (undo.kind !== "restore-board-pieces") throw new Error(undo.kind);
    await undoBoardPieces({ record: undo.record, userId: OWNER });
    expect(h.board["shape:a"]).toEqual(start["shape:a"]);
    expect(h.board["shape:b"]).toEqual(start["shape:b"]);
  });

  // Reverting line: own-pending `if (!isPendingPlacement(shape)) …`.
  it("one kept piece among them: all of it is a proposal, and nobody moves", async () => {
    const before = structuredClone(h.board);
    const result = await door(intoNew(["shape:a", "shape:kept"]));
    expect(result.updated).toMatchObject({ status: "proposed" });
    for (const id of ["shape:a", "shape:kept"])
      expect(h.board[id]).toEqual(before[id]);
    const filed = (await receipts()).find((r) => r.status === "pending")!;
    const [section] = (result.created as { shapeIds: string[] }).shapeIds;
    // The request names where each piece goes, for the approval to apply.
    expect(filed.data.data.update).toEqual([
      { shapeId: "shape:a", parentId: section, x: 24, y: 24 },
      { shapeId: "shape:kept", parentId: section, x: 296, y: 24 },
    ]);
    // The section waits, clear of the pieces still where they were.
    expect(h.board[section].x).toBeGreaterThanOrEqual(240);
  });

  // Reverting line: arrange.ts `for (const [shapeId, size] of resized)`.
  it("a section the person kept is not laid out again at once", async () => {
    h.board["shape:sec"] = piece("shape:sec", {
      type: "frame",
      props: { w: 320, h: 208, name: "Mine" },
      ...KEPT,
    });
    await expectReviewed({
      arrange: [{ section: "shape:sec", pieces: ["shape:a"] }],
    });
  });

  // Reverting line: place-on-board `asWrite` (to `{ patch: changes }`): the
  // pieces would take their new x and y on the page.
  it.each(["noMoves", "oldServer"] as const)(
    "a realtime server that does not know it (%s) moves nothing, and that is said",
    async (kind) => {
      h[kind] = true;
      const before = structuredClone(h.board);
      await expect(door(intoNew(["shape:a", "shape:b"]))).rejects.toMatchObject(
        { reason: "unavailable" }
      );
      for (const id of ["shape:a", "shape:b"])
        expect(h.board[id]).toEqual(before[id]);
    }
  );

  // Reverting line: place-on-board `arranged = planArrange([])` (waits), or
  // `remove: removing` in `planArrange` (at once).
  it.each([
    ["applied", 24],
    ["proposed", 296],
  ] as const)(
    "a piece this call removes leaves no hole once %s",
    async (status, x) => {
      if (status === "proposed")
        await rule("whiteboard.delete_shapes", "propose");
      h.board["shape:sec"] = piece("shape:sec", {
        type: "frame",
        props: { w: 560, h: 208, name: "Ideas" },
      });
      for (const id of ["shape:a", "shape:b"])
        h.board[id].parentId = "shape:sec";
      const result = await door({
        remove: ["shape:a"],
        arrange: [{ section: "shape:sec" }],
      });
      expect(result.removed).toMatchObject({ status });
      expect(result.updated).toMatchObject({ status: "applied" });
      expect(h.board["shape:b"].x).toBe(x);
    }
  );

  // Reverting line: place-on-board `result.created?.status === "proposed"`.
  it("sections that wait for approval take nothing in yet", async () => {
    await rule("whiteboard.place", "propose");
    const result = await door(intoNew(["shape:a"]));
    expect(result.created).toMatchObject({ status: "proposed" });
    expect(result.updated).toBeUndefined();
    expect(result.warnings?.join(" ")).toContain("must be approved first");
    expect(h.applies).toHaveLength(0);
  });
});

describe("every other limit applies first", () => {
  // Reverting line: resolve-agent-governance-decision `? doorRule`.
  it("a person's stricter rule on the act itself wins", async () => {
    await rule("whiteboard.delete_shapes", "propose");
    await expectReviewed({ remove: ["shape:b"] });
    // The rule names removals only: a move still applies.
    const moved = await door({ update: [{ shapeId: "shape:a", x: 5 }] });
    expect(moved.updated).toMatchObject({ status: "applied" });
  });

  // Reverting line: the same (`Never` refuses instead of asking).
  it("a person's Never refuses", async () => {
    await rule("whiteboard.update_shapes", "deny");
    await expect(
      door({ update: [{ shapeId: "shape:a", x: 5 }] })
    ).rejects.toMatchObject({ reason: "denied" });
    expect(h.applies).toHaveLength(0);
  });

  // Reverting line: permission-check `action: "place"` in judgedWriteOf.
  it("placing that asks first makes changing what was placed ask too", async () => {
    await rule("whiteboard.place", "propose");
    await expectReviewed({ update: [{ shapeId: "shape:a", x: 5 }] });
  });

  // Reverting line: place-on-board `preview.decision === "execute" ? lane : {}`.
  it("a key of another space asks", async () => {
    await expectReviewed({ update: [{ shapeId: "shape:a", x: 5 }] }, [
      randomUUID(),
    ]);
  });

  // Reverting line: the same.
  it("the daily ceiling, once reached, asks", async () => {
    await q(
      `insert into governance_ceilings (axis, principal_kind, scope_kind, limit_value, created_by)
       values ('daily_write_count', 'any', 'pod', 0, $1)`,
      [OWNER]
    );
    await expectReviewed({ update: [{ shapeId: "shape:a", x: 5 }] });
  });

  // Reverting line: place-on-board `if (board.access !== "edit")`.
  it("a read-only board is refused", async () => {
    h.access = "read";
    await expect(
      door({ update: [{ shapeId: "shape:a", x: 5 }] })
    ).rejects.toMatchObject({ reason: "read_only" });
    expect(h.applies).toHaveLength(0);
  });
});
