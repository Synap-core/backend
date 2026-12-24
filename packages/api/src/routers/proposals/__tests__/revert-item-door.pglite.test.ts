/**
 * The per-item undo DOOR and the `accepted` item code, through the real tRPC
 * procedures (`proposalsRouter.createCaller`) on PGlite (cleanup pack v3, pod
 * health W2):
 *
 *  - `proposals.revertItem` is human review: an agent's context and a plain
 *    member are FORBIDDEN before anything is undone; the pack's owner undoes
 *    the item and the undo is audited like an item revert of a composite;
 *  - `proposals.rejectItem` takes `accepted` ("keep it as it is") on a
 *    cleanup pack only.
 *
 * Real: the procedures, the review ladder (`computeCanReviewApproval`), the
 * undo service and the item door's write. Every schema table is created from
 * its Drizzle definition. Stubbed: `isPodAdmin` (a flag per user, as the
 * pod-hygiene suites do), the read-only guard, the audit write (a spy, the
 * assertion), events and notifications (fan-out).
 */

import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  beforeEach,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  admins: new Set<string>(),
  audits: [] as Array<Record<string, unknown>>,
  reverts: [] as Array<{ ref: string; materialized: unknown }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pdb = drizzle(client, { schema: schema as never });
  return { ...actual, db: pdb };
});
vi.mock("../../../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: vi.fn(async (userId: string) => h.admins.has(userId)),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn(async () => false),
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async (entry: Record<string, unknown>) => {
    h.audits.push(entry);
    return null;
  }),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
}));
vi.mock(
  "../../../notifications/mark-proposal-notifications-actioned.js",
  () => ({
    markProposalNotificationsActioned: vi.fn(),
  })
);

import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { stableItemRef } from "@synap-core/types/pod-hygiene";
import { proposalsRouter } from "../../proposals.js";
import {
  getCleanupAction,
  registerCleanupAction,
  unregisterCleanupAction,
  type CleanupActionHandler,
} from "../../../services/pod-hygiene/actions/index.js";

const A = "user-a"; // the pack's owner, a pod admin
const M = "user-m"; // a plain member
const AGENT = "agent-a"; // made by A
const OLD = "2026-07-01T00:00:00.000Z";
const REF = stableItemRef("merge_entities", "e1");

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;

function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const base = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    const type = t.endsWith("[]") && !base.endsWith("[]") ? `${base}[]` : base;
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const mergeItem = {
  ref: REF,
  action: "merge_entities",
  subject: { kind: "entity", id: "e1", name: "Acme Inc" },
  evidence: { createdAt: OLD, lastActivityAt: null },
  reversible: false,
  risk: "low",
  snapshot: { updatedAt: OLD },
  params: { winnerId: "w", winnerName: "Acme Corp" },
  origin: "analysis",
  analysis: { verdict: "evidence", claim: "Same email" },
};

async function pack(p: {
  status: string;
  extra?: Record<string, unknown>;
  targetType?: string;
  proposalType?: string;
}): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, workspace_id, target_type, target_id, proposal_type, data,
       created_by, subject_user_id, created_at, updated_at)
     values ($1, $2, null, $3, $4, $5, $6::jsonb, $4, $4, now(), now())`,
    [
      id,
      p.status,
      p.targetType ?? "pod_hygiene",
      A,
      p.proposalType ?? "cleanup_pack",
      JSON.stringify({
        schema: 3,
        origin: "analysis",
        sourceId: A,
        items: [mergeItem],
        ...p.extra,
      }),
    ]
  );
  return id;
}

const appliedPack = () =>
  pack({
    status: "approved",
    extra: {
      outcomes: { [REF]: { outcome: "applied", at: OLD } },
      materialized: { byItem: { [REF]: { loserId: "e1", winnerId: "w" } } },
    },
  });

const caller = (userId: string, agentUserId?: string) =>
  proposalsRouter.createCaller({
    authenticated: true,
    userId,
    ...(agentUserId ? { agentUserId } : {}),
  } as unknown as Parameters<typeof proposalsRouter.createCaller>[0]);

/** The real merge_entities handler, stepped aside for this file. */
let realMerge: CleanupActionHandler | undefined;

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  // The door is pinned with a test-only merge_entities handler: the real one
  // (tested in its own suite) steps aside for this file and is put back after.
  realMerge = getCleanupAction("merge_entities");
  unregisterCleanupAction("merge_entities");
  registerCleanupAction({
    action: "merge_entities",
    async inspect() {
      return { ok: false, reason: "not used here" };
    },
    async apply() {},
    async revert(item, materialized) {
      h.reverts.push({ ref: item.ref, materialized });
    },
  });
});

afterAll(() => {
  unregisterCleanupAction("merge_entities");
  if (realMerge) registerCleanupAction(realMerge);
});

beforeEach(async () => {
  await q(`delete from proposals`);
  await q(`delete from users`);
  await q(
    `insert into users (id, user_type, created_by_user_id) values ($1, 'human', null), ($2, 'human', null), ($3, 'agent', $1)`,
    [A, M, AGENT]
  );
  h.admins = new Set([A]);
  h.audits.length = 0;
  h.reverts.length = 0;
});

describe("proposals.revertItem is human review", () => {
  it("refuses an agent's context, before anything is undone", async () => {
    const id = await appliedPack();
    await expect(
      caller(A, AGENT).revertItem({ proposalId: id, ref: REF })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.reverts).toHaveLength(0);
  });

  it("refuses a plain member of the pod", async () => {
    const id = await appliedPack();
    await expect(
      caller(M).revertItem({ proposalId: id, ref: REF })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.reverts).toHaveLength(0);
    const [row] = (
      await q<{ data: any }>(`select data from proposals where id = $1`, [id])
    ).rows;
    expect(row!.data.outcomes[REF].outcome).toBe("applied");
  });

  it("the pack's owner undoes the item, and the undo is audited", async () => {
    const id = await appliedPack();
    await expect(
      caller(A).revertItem({ proposalId: id, ref: REF })
    ).resolves.toMatchObject({ outcome: "reverted", ref: REF });
    expect(h.reverts).toEqual([
      { ref: REF, materialized: { loserId: "e1", winnerId: "w" } },
    ]);
    expect(h.audits).toContainEqual(
      expect.objectContaining({
        subjectType: "proposal",
        subjectId: id,
        userId: A,
        data: expect.objectContaining({ reverted: true, itemRef: REF }),
      })
    );
  });
});

describe("proposals.rejectItem: `accepted` is for a cleanup pack item only", () => {
  it("records `accepted` on a cleanup pack item", async () => {
    const id = await pack({ status: "pending" });
    await caller(A).rejectItem({
      proposalId: id,
      itemRef: REF,
      reasonCode: "accepted",
    });
    const [row] = (
      await q<{ data: any }>(`select data from proposals where id = $1`, [id])
    ).rows;
    expect(row!.data.dispositions[REF]).toEqual({
      status: "reject",
      reasonCode: "accepted",
    });
  });

  it("refuses `accepted` on any other item pack", async () => {
    const id = await pack({
      status: "pending",
      targetType: "entity",
      proposalType: "capture.graph",
    });
    await expect(
      caller(A).rejectItem({
        proposalId: id,
        itemRef: REF,
        reasonCode: "accepted",
      })
    ).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: expect.stringContaining("cleanup pack only"),
    });
  });
});
