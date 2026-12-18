/**
 * A shape left out WHILE its board change is being approved (plan b24e4f1a,
 * Track 1 slice 2), on a real Postgres (PGlite, tables from the Drizzle
 * schema). The approval holds the proposal's row from the read of the
 * reviewer's decisions to the flip (`approveBoardChange`): a per-item door's
 * write that comes during the board write waits for it, then finds the
 * proposal decided and writes nothing. Before the hold, that write landed
 * while the board got the shape anyway: the disposition said "left out", the
 * board and the approval said "applied".
 *
 * The door's write is `proposals.rejectItem`'s statement (one UPDATE,
 * pending only), fired from inside the board write and not awaited there.
 * PGlite has one connection: a write from outside the approval's
 * transaction waits for it, as Postgres makes a write of a held row wait.
 *
 * Faked: the board floor and write (no realtime server), delivery.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  /** Fired by the board write: the door's write, still in flight. */
  during: null as null | (() => Promise<unknown>),
  inFlight: [] as Array<Promise<unknown>>,
  /** The board write fails (the realtime server is down). */
  fail: false,
  writes: [] as Array<{ update?: Array<{ shapeId: string }> }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: () => undefined,
}));
vi.mock("../../../../services/whiteboards/place-on-board.js", async (orig) => {
  const actual =
    await orig<
      typeof import("../../../../services/whiteboards/place-on-board.js")
    >();
  return {
    ...actual,
    resolveBoardForApprover: async () => ({
      roomId: "room",
      documentId: "doc",
    }),
    applyShapeChanges: async (input: {
      update?: Array<{ shapeId: string }>;
    }) => {
      if (h.during) h.inFlight.push(h.during());
      if (h.fail) throw new actual.BoardPlaceError("unavailable", "down");
      // Let the door's write reach the database before the board answers.
      await new Promise((resolve) => setTimeout(resolve, 20));
      h.writes.push({ update: input.update });
      return { target: "live", shapeIds: [] };
    },
  };
});

import { pgliteAllTablesDdl } from "../../../../__tests__/pglite-ddl.js";
import { proposalExecRegistry } from "../../execution-registry.js";
import type { ProposalExecutorArgs } from "../../execution-registry.js";
import { registerWhiteboardExecutors } from "../whiteboard.js";

const PERSON = "person-1";
const VIEW = randomUUID();
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** `proposals.rejectItem`'s write: merged into the row, pending only. */
function rejectItemWrite(proposalId: string, itemRef: string) {
  return q<{ id: string }>(
    `update proposals
        set data = jsonb_set(coalesce(data, '{}'::jsonb), '{dispositions}',
              coalesce(data -> 'dispositions', '{}'::jsonb)
                || jsonb_build_object($2::text, '{"status":"reject"}'::jsonb), true),
            updated_at = now()
      where id = $1 and status = 'pending'
      returning id`,
    [proposalId, itemRef]
  );
}

async function insertBoardChange(): Promise<ProposalExecutorArgs> {
  const id = randomUUID();
  const workspaceId = randomUUID();
  const data = {
    targetType: "whiteboard",
    changeType: "update_shapes",
    data: {
      viewId: VIEW,
      update: [
        { shapeId: "shape:a", x: 10 },
        { shapeId: "shape:b", w: 300 },
      ],
    },
  };
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, status, created_by, subject_user_id, data)
     values ($1, $2, 'whiteboard', $3, 'update_shapes', 'pending', $4, $4, $5::jsonb)`,
    [id, workspaceId, randomUUID(), PERSON, JSON.stringify(data)]
  );
  return {
    // The row as the approval loaded it: nothing left out yet.
    proposal: {
      id,
      targetType: "whiteboard",
      targetId: "doc",
      proposalType: "update_shapes",
      workspaceId,
      sessionId: null,
      projectId: null,
      agentUserId: null,
      subjectUserId: PERSON,
      sourceMessageId: null,
      data,
    },
    payload: null,
    userId: PERSON,
    input: { proposalId: id },
    ctx: {} as ProposalExecutorArgs["ctx"],
    deps: {
      db: h.db,
      emitProposalReviewed: () => {},
      reportProposalOutcome: () => {},
    } as unknown as ProposalExecutorArgs["deps"],
  } as unknown as ProposalExecutorArgs;
}

async function rowOf(id: string) {
  const { rows } = await q<{ status: string; data: Record<string, unknown> }>(
    `select status, data from proposals where id = $1`,
    [id]
  );
  return rows[0]!;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  registerWhiteboardExecutors();
}, 120_000);

beforeEach(async () => {
  await h.client!.exec("delete from proposals;");
  h.during = null;
  h.inFlight = [];
  h.fail = false;
  h.writes = [];
});

describe("a shape left out while its board change is approved", () => {
  it("the door's write waits for the approval, then finds it decided: nothing says left out what the board got", async () => {
    const args = await insertBoardChange();
    h.during = () => rejectItemWrite(args.input.proposalId, "shape:b");

    const result = await proposalExecRegistry
      .resolveExact("whiteboard/update_shapes")!
      .execute(args);
    const [door] = (await Promise.all(h.inFlight)) as Array<{
      rows: unknown[];
    }>;

    expect(result).toEqual({ success: true });
    expect(h.writes[0]!.update!.map((u) => u.shapeId)).toEqual([
      "shape:a",
      "shape:b",
    ]);
    // The door matched no pending row: it answers CONFLICT ("decided meanwhile").
    expect(door!.rows).toEqual([]);
    const row = await rowOf(args.input.proposalId);
    expect(row.status).toBe("approved");
    expect(row.data.dispositions).toBeUndefined();
    expect(row.data.outcomes).toBeUndefined();
  });

  it("a door's write that landed before the hold is honoured: the shape is left out of the write and recorded so", async () => {
    const args = await insertBoardChange();
    expect(
      (await rejectItemWrite(args.input.proposalId, "shape:b")).rows
    ).toHaveLength(1);

    await proposalExecRegistry
      .resolveExact("whiteboard/update_shapes")!
      .execute(args);

    expect(h.writes[0]!.update!.map((u) => u.shapeId)).toEqual(["shape:a"]);
    const row = await rowOf(args.input.proposalId);
    expect(row.status).toBe("approved");
    expect(
      Object.fromEntries(
        Object.entries(
          row.data.outcomes as Record<string, { outcome: string }>
        ).map(([ref, o]) => [ref, o.outcome])
      )
    ).toEqual({ "shape:a": "applied", "shape:b": "skipped_by_reviewer" });
  });

  it("a board write that fails leaves the proposal pending, and the door's write then lands", async () => {
    const args = await insertBoardChange();
    h.during = () => rejectItemWrite(args.input.proposalId, "shape:b");
    h.fail = true;

    await expect(
      proposalExecRegistry
        .resolveExact("whiteboard/update_shapes")!
        .execute(args)
    ).rejects.toMatchObject({ code: expect.any(String) });
    const [door] = (await Promise.all(h.inFlight)) as Array<{
      rows: unknown[];
    }>;

    expect(door!.rows).toHaveLength(1);
    const row = await rowOf(args.input.proposalId);
    expect(row.status).toBe("pending");
    expect(row.data.dispositions).toEqual({
      "shape:b": { status: "reject" },
    });
  });
});
