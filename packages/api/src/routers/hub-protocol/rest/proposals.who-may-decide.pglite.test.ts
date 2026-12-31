/**
 * WHO MAY DECIDE, on the Hub's list: `GET /proposals` says on each row whether
 * the person reading may decide it, and `decidable=me` keeps only those, with a
 * total that counts the same rows. A member's app listed requests only a space
 * admin decides, and pressing one led to "You can't decide this request".
 *
 * Real, on PGlite: the REST route, `getCaller`, `listProposals`, the review
 * ladder. The key's own middleware is not driven: the test names the caller.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000, hookTimeout: 180_000 });

vi.mock("@synap/database", async (importOriginal) => {
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  const db = drizzle(client, { schema });
  return {
    ...(await importOriginal<Record<string, unknown>>()),
    db,
    getDb: async () => db,
    pglite: client,
  };
});

import * as database from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { DECIDABLE_SCAN_LIMIT } from "../proposals.js";
import { registerProposalsRoutes } from "./proposals.js";
import type { HubHono, HubVariables } from "./_shared.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<unknown>;
    };
  }
).pglite;
const q = (sql: string, params?: unknown[]) => client.query(sql, params);

const [ADMIN, MEMBER, AGENT] = [randomUUID(), randomUUID(), randomUUID()];
/** The default policy: an owner or admin decides, and the one who asked. */
const TEAM = randomUUID();
/** `admins_only`: the one who asked does not decide. */
const STRICT = randomUUID();
/** More requests than one read judges. */
const BUSY = randomUUID();

const ADMINS = Array.from({ length: 5 }, () => randomUUID());
const MEMBERS_OWN = randomUUID();
const MEMBERS_STRICT = randomUUID();

let age = 0;
async function request(id: string, space: string, by: string) {
  await q(
    `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, created_at)
     values ($1,$2,'pending','create','entity',$3,$4::jsonb,$5, now() - ($6 || ' minutes')::interval)`,
    [
      id,
      space,
      randomUUID(),
      JSON.stringify({
        changeType: "create",
        sourceId: by,
        data: { title: "A note", profileSlug: "note" },
      }),
      by,
      String(age++),
    ]
  );
}

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  for (const id of [ADMIN, MEMBER]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@x.test`,
    ]);
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1,$2,'member')`,
      [randomUUID(), id]
    );
  }
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,'agent',$3)`,
    [AGENT, `${AGENT}@x.test`, MEMBER]
  );
  for (const [space, settings] of [
    [TEAM, {}],
    [STRICT, { aiGovernance: { proposalApprovalPolicy: "admins_only" } }],
    [BUSY, {}],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,$3::jsonb)`,
      [space, ADMIN, JSON.stringify(settings)]
    );
    for (const [user, role] of [
      [ADMIN, "owner"],
      [MEMBER, "editor"],
    ])
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
        [randomUUID(), space, user, role]
      );
  }
  for (const id of ADMINS) await request(id, TEAM, ADMIN);
  await request(MEMBERS_OWN, TEAM, MEMBER);
  await request(MEMBERS_STRICT, STRICT, MEMBER);
  await q(
    `insert into proposals (id, workspace_id, status, proposal_type, target_type, target_id, data, created_by, created_at)
     select gen_random_uuid(), $1, 'pending', 'create', 'entity', gen_random_uuid(), $2::jsonb, $3, now()
     from generate_series(1, $4::int)`,
    [
      BUSY,
      JSON.stringify({ changeType: "create", sourceId: ADMIN, data: {} }),
      ADMIN,
      DECIDABLE_SCAN_LIMIT + 1,
    ]
  );
});

interface Reply {
  proposals: Array<{
    id: string;
    viewerCanReview?: boolean;
    viewerCanReviewReason?: string;
  }>;
  total: number;
  hasMore: boolean;
  decidable?: { applied: boolean; totalIsExact: boolean };
}

function ask(userId: string, query: string, agentUserId?: string) {
  const hub: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  hub.use("/*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read"]);
    if (agentUserId) c.set("agentUserId", agentUserId);
    await next();
  });
  registerProposalsRoutes(hub);
  return hub.request(`/proposals?${query}`);
}

async function list(
  userId: string,
  query: string,
  agentUserId?: string
): Promise<Reply> {
  const res = await ask(userId, query, agentUserId);
  const body = (await res.json()) as Reply;
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body;
}

const team = `workspaceId=${TEAM}`;
const strict = `workspaceId=${STRICT}`;

describe("GET /proposals says who may decide", () => {
  it.each(["full", "basic"])(
    "a member without the seat reads no on an admin's request (view=%s)",
    async (view) => {
      const { proposals } = await list(MEMBER, `${team}&view=${view}`);
      expect(proposals).toHaveLength(ADMINS.length + 1);
      for (const id of ADMINS) {
        const row = proposals.find((p) => p.id === id)!;
        expect(row.viewerCanReview).toBe(false);
        expect(row.viewerCanReviewReason).toMatch(/^not-authorized: requires /);
      }
    }
  );

  it("an admin reads yes on the same rows", async () => {
    const { proposals } = await list(ADMIN, team);
    expect(proposals).toHaveLength(ADMINS.length + 1);
    expect(proposals.every((p) => p.viewerCanReview === true)).toBe(true);
  });

  it("a member's own request follows the space's policy", async () => {
    const own = (r: Reply, id: string) =>
      r.proposals.find((p) => p.id === id)?.viewerCanReview;
    expect(own(await list(MEMBER, team), MEMBERS_OWN)).toBe(true);
    expect(own(await list(MEMBER, strict), MEMBERS_STRICT)).toBe(false);
  });
});

describe("GET /proposals?decidable=me", () => {
  it("a member keeps only what they may decide, and the total says so", async () => {
    const mine = await list(MEMBER, `${team}&decidable=me`);
    expect(mine.proposals.map((p) => p.id)).toEqual([MEMBERS_OWN]);
    expect(mine).toMatchObject({
      total: 1,
      hasMore: false,
      decidable: { applied: true, totalIsExact: true },
    });
    expect(await list(MEMBER, `${strict}&decidable=me`)).toMatchObject({
      proposals: [],
      total: 0,
      hasMore: false,
    });
  });

  it("an admin's pages hold every row once, in order, and agree with the total", async () => {
    const pages = [
      await list(ADMIN, `${team}&decidable=me&limit=4`),
      await list(ADMIN, `${team}&decidable=me&limit=4&offset=4`),
    ];
    expect(pages.map((p) => p.total)).toEqual([6, 6]);
    expect(pages.map((p) => p.hasMore)).toEqual([true, false]);
    expect(pages.flatMap((p) => p.proposals.map((r) => r.id))).toEqual([
      ...ADMINS,
      MEMBERS_OWN,
    ]);
  });

  it("past the scan the total is said to be a floor", async () => {
    const busy = await list(ADMIN, `workspaceId=${BUSY}&decidable=me&limit=1`);
    expect(busy).toMatchObject({
      total: DECIDABLE_SCAN_LIMIT,
      hasMore: true,
      decidable: { applied: true, totalIsExact: false },
    });
  });

  it("an agent's key keeps the list it had, and is told the filter did not apply", async () => {
    const before = await list(MEMBER, team, AGENT);
    const asked = await list(MEMBER, `${team}&decidable=me`, AGENT);
    expect(before.decidable).toBeUndefined();
    expect(before.total).toBe(ADMINS.length + 1);
    expect(asked.decidable).toEqual({ applied: false, totalIsExact: true });
    expect(asked.total).toBe(before.total);
    expect(asked.proposals).toEqual(before.proposals);
    expect(before.proposals.some((p) => "viewerCanReview" in p)).toBe(false);
  });

  it("an unknown value is refused, never an unfiltered list", async () => {
    expect((await ask(MEMBER, "decidable=anyone")).status).toBe(400);
  });
});
