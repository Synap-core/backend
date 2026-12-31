/**
 * The outcome of a request for a secret is polled for the person it is for.
 * Anybody else gets the answer of an id that names nothing.
 *
 * The real door on PGlite (`GET /vault/request/:id`).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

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
vi.mock("../../../utils/audit-log.js", () => ({ auditLog: async () => null }));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
import { OpenAPIHono } from "@hono/zod-openapi";
import * as database from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerVaultRoutes } from "./vault.js";
import type { HubHono, HubVariables } from "./_shared.js";

const client = (
  database as unknown as {
    pglite: {
      exec: (sql: string) => Promise<unknown>;
      query: (
        sql: string,
        params?: unknown[]
      ) => Promise<{ rows: Array<Record<string, unknown>> }>;
    };
  }
).pglite;
const q = async (sql: string, params?: unknown[]) =>
  (await client.query(sql, params)).rows;

const [ANA, BEN, AGENT, SPACE] = [
  randomUUID(),
  randomUUID(),
  randomUUID(),
  randomUUID(),
];
/** Ana's agent asks her, in a space Ben is in too. */
async function ask(over: { type?: string; target?: string } = {}) {
  const id = randomUUID();
  await q(
    `insert into proposals (id, workspace_id, target_type, target_id, proposal_type, data, status, subject_user_id, created_by, agent_user_id)
     values ($1,$2,$3,'mail:api_key',$4,'{"ttl":60}'::jsonb,'pending',$5,$6,$6)`,
    [
      id,
      SPACE,
      over.target ?? "vault",
      over.type ?? "vault.request",
      ANA,
      AGENT,
    ]
  );
  return id;
}

const poll = async (userId: string, proposalId: string) => {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("/*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read"]);
    (c as unknown as { set: (k: string, v: unknown) => void }).set(
      "agentUserId",
      AGENT
    );
    await next();
  });
  registerVaultRoutes(app);
  const res = await app.request(`/vault/request/${proposalId}`);
  return { status: res.status, body: await res.json() };
};

beforeAll(async () => {
  await client.exec(pgliteAllTablesDdl());
  await q(
    `insert into workspaces (id, owner_id, name) values ($1,$2,'Shared')`,
    [SPACE, ANA]
  );
  for (const id of [ANA, BEN]) {
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@test.test`,
    ]);
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
      [randomUUID(), SPACE, id]
    );
  }
});

describe("a request for a secret", () => {
  it("is polled for its person only, and only as a request for a secret", async () => {
    const id = await ask();
    expect(await poll(ANA, id)).toMatchObject({
      status: 200,
      body: { status: "pending" },
    });
    const missing = await poll(BEN, randomUUID());
    expect(missing.status).toBe(404);
    expect(await poll(BEN, id)).toEqual(missing);
    const message = await ask({
      target: "messaging",
      type: "messaging.external.send",
    });
    expect(await poll(ANA, message)).toEqual(missing);
  });
});
