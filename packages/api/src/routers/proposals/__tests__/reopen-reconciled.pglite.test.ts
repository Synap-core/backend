/**
 * UNDO of a reconciler's close (reconciler build, slice 2): a person reopens
 * a proposal the Waits reconciler expired (`data.ended.waitId`), and the pod
 * never closes it again.
 *
 * SEAM: the REAL `proposals.reopen`, its real review ladder, the real status
 * door and the REAL 6-hourly expiry pass on PGlite, with the pending dedup
 * index of migration 0208. Only the realtime fan-out, the bell rows, the room
 * post and the blob store are stubbed. Each case rules a wrong rule out:
 *  - reopened, then swept: still pending, while its untouched twins are ended
 *    by BOTH sweeps (rules out "the sweeps had nothing to do");
 *  - an ordinary expiry: refused (rules out "any expired row reopens");
 *  - an outsider and an agent: refused (the same ladder; the keep is a
 *    person's);
 *  - the same request filed again meanwhile: CONFLICT, never a raw 23505;
 *  - a filing that claims `keptByPerson`: the claim is dropped.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema }) as unknown as typeof actual.db;
  return {
    ...actual,
    db,
    getDb: async () => db,
    // Its default executor is the package's own pool: run it on this one.
    retireProposalsSatisfiedBy: (
      fact: Parameters<typeof actual.retireProposalsSatisfiedBy>[0]
    ) => actual.retireProposalsSatisfiedBy(fact, db),
    // Its own scan, its own suite.
    expireOrphanedStageGates: async () => [],
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  getBoss: () => ({ send: async () => null }),
  dispatchOwed: async () => 0,
}));
vi.mock("../../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));
vi.mock("../../../utils/store-entity-source-blob.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  discardProposalSourceBlob: vi.fn(async () => undefined),
}));
vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({ markProposalNotificationsActioned: vi.fn() })
);
vi.mock("../../../services/playbooks/stage-child.js", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  roomLine: vi.fn(async () => "message-1"),
}));

import { db, insertPendingProposal, transitionProposal } from "@synap/database";
import { eq } from "drizzle-orm";
import { proposals } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { expireLapsedProposals } from "../../../services/proposals/expire-lapsed-proposals.js";
import { proposalFateFields } from "../../../services/proposals/proposal-fate.js";
import { proposalsRouter } from "../../proposals.js";

const OWNER = randomUUID();
const OUTSIDER = randomUUID();
const AGENT = randomUUID();
const WS = randomUUID();
const ENTITY = randomUUID();
const DAY = 86_400_000;

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const as = (userId: string, extra: Record<string, unknown> = {}) =>
  proposalsRouter.createCaller({
    db,
    authenticated: true,
    userId,
    workspaceId: null,
    ...extra,
  } as never);

/** The agent's request to set `properties` on the entity, filed `days` ago. */
async function file(
  properties: Record<string, unknown>,
  days = 0,
  dedupHash: string | null = null
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data,
       status, agent_user_id, subject_user_id, created_by, dedup_hash, created_at)
     values ($1,$2,'entity',$3,'update',$4::jsonb,'pending',$5,$6,$6,$7,$8)`,
    [
      id,
      WS,
      ENTITY,
      JSON.stringify({
        targetType: "entity",
        targetId: ENTITY,
        changeType: "update",
        data: { id: ENTITY, properties },
      }),
      AGENT,
      OWNER,
      dedupHash,
      new Date(Date.now() - days * DAY),
    ]
  );
  return id;
}

const close = (id: string, waitId?: string) =>
  transitionProposal(db, {
    to: "expired",
    ended: waitId ? { reason: "reconciled", waitId } : { reason: "lapsed" },
    where: eq(proposals.id, id),
  });

const rowOf = async (id: string) =>
  (
    await q<{
      status: string;
      data: Record<string, unknown>;
      created_at: Date;
    }>(`select status, data, created_at from proposals where id = $1`, [id])
  ).rows[0]!;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index proposals_agent_dedup_uq on proposals (dedup_hash)
       where status = 'pending' and agent_user_id is not null and dedup_hash is not null`
  );
  for (const [id, type] of [
    [OWNER, "human"],
    [OUTSIDER, "human"],
    [AGENT, "agent"],
  ]) {
    await q(`insert into users (id, email, user_type) values ($1, $2, $3)`, [
      id,
      `${id}@example.test`,
      type,
    ]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [WS, OWNER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), WS, OWNER]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties)
     values ($1,$2,$3,'note','T','{"stage":"done"}'::jsonb)`,
    [ENTITY, OWNER, WS]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from proposals`);
});

describe("proposals.reopen on a reconciler's close", () => {
  it("puts it back in the queue, kept by the person, and no sweep ends it again", async () => {
    // Already satisfied: `retireNoOpEntityUpdates` would end it.
    const satisfied = await file({ stage: "done" });
    // 20 days with no answer: `expireUnansweredRequests` would end it.
    const old = await file({ stage: "other" }, 20);
    for (const id of [satisfied, old]) {
      await close(id, "wait-1");
      expect(await as(OWNER).reopen({ proposalId: id })).toEqual({
        success: true,
      });
      const row = await rowOf(id);
      expect(row.status).toBe("pending");
      expect(row.data.ended).toBeUndefined();
      expect(row.data.keptByPerson).toMatchObject({
        by: OWNER,
        waitId: "wait-1",
      });
      expect(row.data.data).toBeTruthy();
    }
    const satisfiedTwin = await file({ stage: "done" });
    const oldTwin = await file({ stage: "other" }, 20);

    await expireLapsedProposals();

    expect((await rowOf(satisfiedTwin)).status).toBe("expired");
    expect((await rowOf(oldTwin)).status).toBe("expired");
    expect((await rowOf(satisfied)).status).toBe("pending");
    expect((await rowOf(old)).status).toBe("pending");

    // And the date a person reads agrees: it has none.
    const fateOf = (row: Awaited<ReturnType<typeof rowOf>>) =>
      proposalFateFields({
        status: "pending",
        proposalType: "update",
        targetType: "entity",
        data: row.data,
        createdAt: row.created_at,
      }).fate;
    expect(fateOf(await rowOf(old))).not.toHaveProperty("endsAt");
    expect(fateOf(await rowOf(oldTwin))).toHaveProperty("endsAt");
  });

  it("refuses an ordinary expiry", async () => {
    const id = await file({ stage: "x" });
    await close(id);
    await expect(as(OWNER).reopen({ proposalId: id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect((await rowOf(id)).status).toBe("expired");
  });

  it("keeps the review ladder, and is a person's act", async () => {
    const id = await file({ stage: "x" });
    await close(id, "wait-1");
    await expect(as(OUTSIDER).reopen({ proposalId: id })).rejects.toMatchObject(
      { code: "FORBIDDEN" }
    );
    // Even the agent that filed it.
    await expect(
      as(OWNER, { agentUserId: AGENT }).reopen({ proposalId: id })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: expect.stringMatching(/Only a person can reopen/),
    });
    expect((await rowOf(id)).status).toBe("expired");
  });

  it("the same request already waiting: a clear conflict, both rows as they were", async () => {
    const id = await file({ stage: "x" }, 0, "hash-1");
    await close(id, "wait-1");
    const again = await file({ stage: "x" }, 0, "hash-1");
    await expect(as(OWNER).reopen({ proposalId: id })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/already waiting for review/),
    });
    const row = await rowOf(id);
    expect(row.status).toBe("expired");
    expect(row.data.keptByPerson).toBeUndefined();
    expect((await rowOf(again)).status).toBe("pending");
  });

  it("a rejected proposal still reopens, with no keep", async () => {
    const id = await file({ stage: "x" });
    await q(`update proposals set status = 'rejected' where id = $1`, [id]);
    await as(OWNER).reopen({ proposalId: id });
    const row = await rowOf(id);
    expect(row.status).toBe("pending");
    expect(row.data.keptByPerson).toBeUndefined();
  });

  it("a kept row rejected, then requeued, loses the keep", async () => {
    const id = await file({ stage: "x" });
    await close(id, "wait-1");
    await as(OWNER).reopen({ proposalId: id });
    await q(`update proposals set status = 'rejected' where id = $1`, [id]);
    await as(OWNER).reopen({ proposalId: id });
    const row = await rowOf(id);
    expect(row.status).toBe("pending");
    expect(row.data.keptByPerson).toBeUndefined();
    expect(row.data.data).toBeTruthy();
  });

  it("refuses a plan that is partly applied", async () => {
    const id = await file({ stage: "x" });
    await q(
      `update proposals set data = data || '{"planFailure":{"compensation":{"notCompensated":[{"step":1}]}}}'::jsonb where id = $1`,
      [id]
    );
    await close(id, "wait-1");
    await expect(as(OWNER).reopen({ proposalId: id })).rejects.toMatchObject({
      code: "CONFLICT",
      message: expect.stringMatching(/could not be undone/),
    });
    expect((await rowOf(id)).status).toBe("expired");
  });

  it("a filing cannot claim the keep for itself", async () => {
    const { proposal } = await insertPendingProposal(
      {
        workspaceId: WS,
        targetType: "entity",
        targetId: ENTITY,
        proposalType: "update",
        data: {
          targetType: "entity",
          changeType: "update",
          data: { id: ENTITY, properties: { stage: "y" } },
          keptByPerson: { by: OWNER, at: "x", waitId: "w" },
        },
        createdBy: OWNER,
        subjectUserId: OWNER,
        agentUserId: AGENT,
      } as never,
      db
    );
    const { data } = await rowOf(proposal.id);
    expect(data.keptByPerson).toBeUndefined();
    expect(data.data).toBeTruthy();
  });
});
