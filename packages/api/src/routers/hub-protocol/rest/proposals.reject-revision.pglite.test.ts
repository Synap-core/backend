/**
 * Rejecting names the version the person saw, over Hub REST and in a batch.
 *
 * The defect: `POST /proposals/:id/reject` read only `reason` and
 * `reasonCode`, so an `expectedRevision` was dropped without a word although
 * `proposals.reject` checks one. A person tapping Reject on an old card
 * rejected the corrected request, unseen. The per-item door and `batchReject`
 * had no revision at all.
 *
 * Real: PGlite, the REST routes, the proposals router, the status door.
 * Stubbed: the review ladder (its own suites) and the caller context (a
 * signed-in person). Cannot see: production Postgres, a real app token.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  owner: globalThis.crypto.randomUUID() as string,
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../proposals/review-authority.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  assertCanReviewProposal: async () => undefined,
}));
vi.mock("../utils.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createHubProtocolCallerContext: async () => ({
    authenticated: true,
    userId: h.owner,
  }),
}));

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { proposalsRouter } from "../../proposals.js";
import { registerProposalsRoutes } from "./proposals.js";
import type { HubHono, HubVariables } from "./_shared.js";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const AGENT = randomUUID();
const WS = randomUUID();

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  await q(
    `insert into users (id, user_type) values ($1, 'human'), ($2, 'agent')`,
    [h.owner, AGENT]
  );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'W', '{}'::jsonb)`,
    [WS, h.owner]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), WS, h.owner]
  );
}, 120_000);

/** A pending two-item list the agent filed, revised `revisions` times since. */
async function pending(revisions = 0): Promise<string> {
  const id = randomUUID();
  const data = {
    operations: [
      { op: "create", ref: "$op0", profileSlug: "person", title: "Marie" },
      { op: "create", ref: "$op1", profileSlug: "person", title: "Paul" },
    ],
  };
  const history = Array.from({ length: revisions }, () => ({
    at: new Date().toISOString(),
    by: h.owner,
    actingAgentUserId: AGENT,
  }));
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, workspace_id, agent_user_id, created_by, data, revision_history, created_at, updated_at)
     values ($1, 'pending', 'composite', 'entity', $2, $3, $4, $5, $6::jsonb, $7::jsonb, now(), now())`,
    [id, id, WS, AGENT, AGENT, JSON.stringify(data), JSON.stringify(history)]
  );
  return id;
}

async function rowOf(id: string) {
  const { rows } = await q<{
    status: string;
    rejection_reason: string | null;
    data: { dispositions?: Record<string, unknown> };
  }>(`select status, rejection_reason, data from proposals where id = $1`, [
    id,
  ]);
  return rows[0]!;
}

async function post(path: string, body?: Record<string, unknown>) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", h.owner);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerProposalsRoutes(app);
  const text = body ? JSON.stringify(body) : "";
  const res = await app.request(path, {
    method: "POST",
    ...(body
      ? {
          headers: {
            "content-type": "application/json",
            "content-length": String(Buffer.byteLength(text)),
          },
          body: text,
        }
      : {}),
  });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const NOT_A_REVISION = [-1, 1.5, "0", null];

describe("POST /proposals/:id/reject names the version the person saw", () => {
  it("a request corrected since is not rejected from the old card: 409, typed, still pending", async () => {
    const id = await pending(1); // the card was drawn at revision 0
    const res = await post(`/proposals/${id}/reject`, {
      expectedRevision: 0,
      reason: "Wrong price",
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body).toMatchObject({
      code: "REVIEWED_REVISION_STALE",
      error: expect.stringContaining("changed since you reviewed it"),
    });
    expect(await rowOf(id)).toMatchObject({
      status: "pending",
      rejection_reason: null,
    });
  });

  it("the version on screen is the current one: rejected", async () => {
    const id = await pending(1);
    const res = await post(`/proposals/${id}/reject`, { expectedRevision: 1 });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await rowOf(id)).status).toBe("rejected");
  });

  it.each([{ reason: "No" }, undefined])(
    "an older client names no revision (body %j): rejected as before",
    async (body) => {
      const id = await pending(1);
      const res = await post(`/proposals/${id}/reject`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await rowOf(id)).status).toBe("rejected");
    }
  );

  it.each(NOT_A_REVISION)("%j is not a revision: 400", async (value) => {
    const id = await pending();
    const res = await post(`/proposals/${id}/reject`, {
      expectedRevision: value,
    });
    expect(res.status).toBe(400);
    expect((await rowOf(id)).status).toBe("pending");
  });
});

describe("POST /proposals/:id/items/:itemRef/reject names it too", () => {
  it("a list revised since: 409, typed, nothing dropped", async () => {
    const id = await pending(1);
    const res = await post(`/proposals/${id}/items/$op0/reject`, {
      expectedRevision: 0,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(409);
    expect(res.body.code).toBe("REVIEWED_REVISION_STALE");
    expect((await rowOf(id)).data.dispositions).toBeUndefined();
  });

  it.each([{ expectedRevision: 1 }, { reason: "No" }])(
    "the current revision, or none (%j): the item is dropped",
    async (body) => {
      const id = await pending(1);
      const res = await post(`/proposals/${id}/items/$op0/reject`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect((await rowOf(id)).data.dispositions).toHaveProperty("$op0");
    }
  );

  it.each(NOT_A_REVISION)("%j is not a revision: 400", async (value) => {
    const id = await pending();
    const res = await post(`/proposals/${id}/items/$op0/reject`, {
      expectedRevision: value,
    });
    expect(res.status).toBe(400);
    expect((await rowOf(id)).data.dispositions).toBeUndefined();
  });
});

describe("batchReject binds each row it is given a revision for", () => {
  it("a row revised since is refused alone; the current and the unnamed are rejected", async () => {
    const stale = await pending(1);
    const current = await pending(1);
    const unnamed = await pending(1);
    const answer = await proposalsRouter
      .createCaller({ authenticated: true, userId: h.owner } as never)
      .batchReject({
        proposalIds: [stale, current, unnamed],
        expectedRevisions: { [stale]: 0, [current]: 1 },
      });
    expect(answer.rejectedIds).toEqual([current, unnamed]);
    expect(answer.results[0]).toMatchObject({
      proposalId: stale,
      outcome: "failed",
      errorCode: "CONFLICT",
    });
    expect((await rowOf(stale)).status).toBe("pending");
  });
});
