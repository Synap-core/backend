/**
 * `DELETE /vault/secrets/:id` (finding 8487543c): a call that is not the
 * person's own ASKS, and the person's own call deletes at once. On PGlite,
 * through the REAL Hub route, the REAL gate and proposal writer, and the REAL
 * approve dispatch and executor.
 *
 * Before the fix every one of these calls deleted the secret at once: each
 * "stays" and "one request" assertion below is red without it.
 *
 * Not covered: the auth door that sets these request variables from a key
 * (`_middleware/auth*.test.ts`), and a production Postgres.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema: schema as never });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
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

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { encryptServerSide } from "@synap/database";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../proposals.js";
import { registerVaultRoutes } from "./vault.js";
import type { HubVariables } from "./_shared.js";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const OTHER = randomUUID();

/** What the auth door resolves for each kind of caller acting for OWNER. */
const AGENT_KEY = { agentUserId: AGENT, keyType: "hub_inbound" };
const SYNAP_AI_TURN = { keyType: "is_internal" };
const SERVICE_KEY = {
  keyType: "service",
  keyPrincipal: { kind: "human", userId: OWNER },
};
const PERSON_SESSION = {};
const PERSON_KEY = {
  keyType: "user_pat",
  keyPrincipal: { kind: "human", userId: OWNER },
};

async function del(id: string, caller: Record<string, unknown>) {
  const app = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", OWNER);
    c.set("scopes", ["hub-protocol.write"]);
    for (const [k, v] of Object.entries(caller)) c.set(k as never, v as never);
    await next();
  });
  registerVaultRoutes(app);
  const res = await app.request(`/vault/secrets/${id}`, { method: "DELETE" });
  return {
    status: res.status,
    body: (await res.json()) as Record<string, unknown>,
  };
}

const approveAs = (userId: string, proposalId: string) =>
  proposalsRouter
    .createCaller({ authenticated: true, userId } as never)
    .approve({ proposalId, expectedRevision: 0 });

async function seedSecret(owner = OWNER): Promise<string> {
  const id = randomUUID();
  const blob = encryptServerSide("sk_live_0123456789", {
    column: "secrets.encrypted_data",
    rowId: id,
  });
  await q(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, encryption_mode, created_at, updated_at)
     values ($1, $2, 'Stripe key', 'api_key', $3, $4, $5, 'server', now(), now())`,
    [id, owner, blob.encryptedData, blob.iv, blob.authTag]
  );
  return id;
}

async function isLive(id: string): Promise<boolean> {
  const { rows } = await q<{ deleted_at: unknown }>(
    `select deleted_at from secrets where id = $1`,
    [id]
  );
  return rows[0]!.deleted_at === null;
}

async function filed() {
  const { rows } = await q<{
    id: string;
    status: string;
    target_type: string;
    target_id: string;
    proposal_type: string;
    workspace_id: string | null;
  }>(
    `select id, status, target_type, target_id, proposal_type, workspace_id from proposals`
  );
  return rows;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, user_type) values ($1, 'human'), ($2, 'human')`,
    [OWNER, OTHER]
  );
  // The person's own Synap AI: who an unnamed AI turn is attributed to.
  await q(
    `insert into users (id, user_type, created_by_user_id, is_personal_agent) values ($1, 'agent', $2, true)`,
    [AGENT, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from secrets`);
  await q(`delete from proposals`);
});

describe("an agent key", () => {
  it("asks: the secret stays, and a second delete files nothing new", async () => {
    const id = await seedSecret();
    const first = await del(id, AGENT_KEY);
    expect(first.status).toBe(202);
    expect(first.body).toMatchObject({ status: "proposed" });
    expect(first.body.reviewUrl).toContain(String(first.body.proposalId));
    expect(await isLive(id)).toBe(true);

    const second = await del(id, AGENT_KEY);
    expect(second.status).toBe(202);
    expect(second.body.proposalId).toBe(first.body.proposalId);
    expect(await filed()).toEqual([
      expect.objectContaining({
        id: first.body.proposalId,
        status: "pending",
        target_type: "secret",
        target_id: id,
        proposal_type: "delete",
        workspace_id: null,
      }),
    ]);
    expect(await isLive(id)).toBe(true);
  });

  it("the person's approval deletes it; asking again is a 404", async () => {
    const id = await seedSecret();
    const { body } = await del(id, AGENT_KEY);
    await approveAs(OWNER, String(body.proposalId));
    expect(await isLive(id)).toBe(false);
    expect((await filed())[0]!.status).toBe("approved");

    expect((await del(id, AGENT_KEY)).status).toBe(404);
    expect(await filed()).toHaveLength(1);
  });

  it("somebody else cannot approve it", async () => {
    const id = await seedSecret();
    const { body } = await del(id, AGENT_KEY);
    await expect(approveAs(OTHER, String(body.proposalId))).rejects.toThrow();
    expect(await isLive(id)).toBe(true);
  });

  it("an unknown id is a 404 and files nothing", async () => {
    expect((await del(randomUUID(), AGENT_KEY)).status).toBe(404);
    expect(await filed()).toEqual([]);
  });

  it("another person's secret is refused, never proposed", async () => {
    const id = await seedSecret(OTHER);
    expect((await del(id, AGENT_KEY)).status).toBe(403);
    expect(await filed()).toEqual([]);
    expect(await isLive(id)).toBe(true);
  });
});

describe("a call that names no agent and is not the person's own", () => {
  it.each([
    ["Synap AI's turn", SYNAP_AI_TURN],
    ["a service key", SERVICE_KEY],
  ])("%s asks too, once", async (_name, caller) => {
    const id = await seedSecret();
    const first = await del(id, caller);
    const second = await del(id, caller);
    expect([first.status, second.status]).toEqual([202, 202]);
    expect(second.body.proposalId).toBe(first.body.proposalId);
    expect(await filed()).toHaveLength(1);
    expect(await isLive(id)).toBe(true);
  });
});

describe("the person", () => {
  it.each([
    ["their session", PERSON_SESSION],
    ["their own key", PERSON_KEY],
  ])("%s deletes at once, with no request", async (_name, caller) => {
    const id = await seedSecret();
    const res = await del(id, caller);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(await isLive(id)).toBe(false);
    expect(await filed()).toEqual([]);
  });

  it("an unknown id is a 404", async () => {
    expect((await del(randomUUID(), PERSON_SESSION)).status).toBe(404);
  });
});
