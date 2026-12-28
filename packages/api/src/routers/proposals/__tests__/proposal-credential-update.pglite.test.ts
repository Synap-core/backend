/**
 * An agent's credential change, from the filed request to the applied key, on
 * PGlite: the REAL `proposals.repair` hand-over (an add is also FILED through
 * the real Hub route and the real gate), the REAL vault create door and
 * the REAL approve dispatch and executor.
 *
 * Pins: the request holds no key; approving before a person added one changes
 * nothing; a ref the person did not add themselves is refused; approving after
 * the hand-over writes the key as the approver and leaves one secret; whether a
 * key was typed new is the person's own hand-over, not the request's revisable
 * data; a copied secret is retired only when it is the actor's own and no key.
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
    vaultCreates: [] as Array<Record<string, unknown>>,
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

import {
  SecretsVaultRepository,
  decryptServerSide,
  encryptServerSide,
} from "@synap/database";
import { OpenAPIHono } from "@hono/zod-openapi";
import { registerCapabilityConnectionsRoutes } from "../../hub-protocol/rest/capability-connections.js";
import type { HubVariables } from "../../hub-protocol/rest/_shared.js";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { proposalsRouter } from "../../proposals.js";
import { consumeCopiedSecret } from "../../../services/capabilities/capability-connections.js";
import { makeVaultReference } from "@synap-core/types/vault";

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

const OWNER = randomUUID();
const AGENT = randomUUID();
const CAP = randomUUID();
const OLD_KEY = "sk_live_OLD-KEY-0123456789";
const NEW_KEY = "sk_live_TYPED-BY-THE-PERSON-0123456789";

const caller = () =>
  proposalsRouter.createCaller({
    authenticated: true,
    userId: OWNER,
  } as never);

async function seedCredential(): Promise<string> {
  const id = randomUUID();
  const blob = encryptServerSide(OLD_KEY, {
    column: "secrets.encrypted_data",
    rowId: id,
  });
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, is_default, is_pod_wide, encrypted_data, iv, auth_tag, encryption_mode, created_at, updated_at)
     values ($1, $2, 'Work key', 'api_key', $3, false, false, $4, $5, $6, 'server', now(), now())`,
    [id, OWNER, CAP, blob.encryptedData, blob.iv, blob.authTag]
  );
  return id;
}

async function fileRequest(
  credentialId: string,
  extra: Record<string, unknown> = {}
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into proposals (id, status, proposal_type, target_type, target_id, data, revision_history, agent_user_id, created_by, created_at, updated_at)
     values ($1, 'pending', 'update_credential', 'capability', $2, $3::jsonb, '[]'::jsonb, $4, $5, now(), now())`,
    [
      id,
      credentialId,
      JSON.stringify({
        targetType: "capability",
        changeType: "update_credential",
        data: {
          id: credentialId,
          credentialId,
          capabilityId: CAP,
          needsKey: true,
          changes: {},
          name: "Work key",
          ...extra,
        },
      }),
      AGENT,
      OWNER,
    ]
  );
  return id;
}

async function keyOf(id: string): Promise<string> {
  const { rows } = await q<{
    encrypted_data: string;
    iv: string;
    auth_tag: string;
  }>(`select encrypted_data, iv, auth_tag from secrets where id = $1`, [id]);
  const r = rows[0]!;
  return decryptServerSide(
    { encryptedData: r.encrypted_data, iv: r.iv, authTag: r.auth_tag },
    { column: "secrets.encrypted_data", rowId: id }
  );
}

async function proposalOf(id: string) {
  const { rows } = await q<{
    status: string;
    data: unknown;
    revision_history: unknown;
  }>(`select status, data, revision_history from proposals where id = $1`, [
    id,
  ]);
  return rows[0]!;
}

async function liveSecrets(): Promise<number> {
  const { rows } = await q<{ n: number }>(
    `select count(*)::int as n from secrets where deleted_at is null`
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
  // The person's own agent: what lets them decide its pod-wide request.
  await q(
    `insert into users (id, user_type, created_by_user_id) values ($1, 'agent', $2)`,
    [AGENT, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from secrets`);
  await q(`delete from proposals`);
  vi.spyOn(SecretsVaultRepository.prototype, "create").mockImplementation(
    async (input, userId: string) => {
      const data = input as unknown as Record<string, unknown>;
      h.vaultCreates.push({ ...data, userId });
      const id = (data.id as string | undefined) ?? randomUUID();
      await q(
        `insert into secrets (id, user_id, name, type, category, encrypted_data, iv, auth_tag, encryption_mode, created_at, updated_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'server', now(), now())`,
        [
          id,
          userId,
          data.name,
          data.type,
          data.category ?? null,
          data.encryptedData,
          data.iv,
          data.authTag,
        ]
      );
      return {
        id,
        name: data.name,
        type: data.type,
        createdAt: new Date(),
      } as never;
    }
  );
});

describe("approving an agent's credential change", () => {
  it("applies the key the person added, as them, and leaves one secret", async () => {
    const cred = await seedCredential();
    const id = await fileRequest(cred);

    await expect(
      caller().approve({ proposalId: id, expectedRevision: 0 })
    ).rejects.toThrow(/Add the new key/);
    expect(await keyOf(cred)).toBe(OLD_KEY);

    const options = await caller().repairOptions({ proposalId: id });
    expect(options.setup?.params).toEqual([
      expect.objectContaining({ name: "newKey", secret: true }),
    ]);
    const { revision } = (await caller().repair({
      proposalId: id,
      setup: { newKey: { kind: "new", value: NEW_KEY } },
      expectedRevision: 0,
    })) as { revision: number };

    const filed = await proposalOf(id);
    expect(JSON.stringify(filed)).not.toContain(NEW_KEY);
    expect(await keyOf(cred)).toBe(OLD_KEY);

    await caller().approve({ proposalId: id, expectedRevision: revision });
    expect(await keyOf(cred)).toBe(NEW_KEY);
    expect((await proposalOf(id)).status).toBe("approved");
    expect(await liveSecrets()).toBe(1);
  });

  it("refuses a secret the request names that the person did not add", async () => {
    const cred = await seedCredential();
    const other = await seedCredential();
    const id = await fileRequest(cred, { newKeySecretId: other });
    await expect(
      caller().approve({ proposalId: id, expectedRevision: 0 })
    ).rejects.toThrow(/Add the new key/);
    expect(await keyOf(cred)).toBe(OLD_KEY);
  });
});

describe("an agent's add, filed through the real route and gate", () => {
  it("stores nothing until approved, then adds as the approver", async () => {
    const app = new OpenAPIHono<{ Variables: HubVariables }>();
    app.use("*", async (c, next) => {
      c.set("userId", OWNER);
      c.set("scopes", ["hub-protocol.write"]);
      c.set("agentUserId" as never, AGENT as never);
      c.set("keyType" as never, "hub_inbound" as never);
      await next();
    });
    registerCapabilityConnectionsRoutes(app);
    const cap = randomUUID();

    const res = await app.request(`/capabilities/${cap}/credentials`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ label: "Agent's ask", value: "sk_SENT-BY-AGENT" }),
    });
    expect(res.status).toBe(202);
    const { proposalId } = (await res.json()) as { proposalId: string };
    expect(await liveSecrets()).toBe(0);
    expect(JSON.stringify(await proposalOf(proposalId))).not.toContain(
      "sk_SENT-BY-AGENT"
    );

    const { revision } = (await caller().repair({
      proposalId,
      setup: { newKey: { kind: "new", value: NEW_KEY } },
      expectedRevision: 0,
    })) as { revision: number };
    await caller().approve({ proposalId, expectedRevision: revision });

    const { rows } = await q<{ id: string; user_id: string; name: string }>(
      `select id, user_id, name from secrets where capability_id = $1 and deleted_at is null`,
      [cap]
    );
    expect(rows).toEqual([
      expect.objectContaining({ user_id: OWNER, name: "Agent's ask" }),
    ]);
    expect(await keyOf(rows[0]!.id)).toBe(NEW_KEY);
    expect(await liveSecrets()).toBe(1);
  });
});

async function seedFreeSecret(owner: string, name = "Picked"): Promise<string> {
  const id = randomUUID();
  const blob = encryptServerSide("sk_PICKED-0123456789", {
    column: "secrets.encrypted_data",
    rowId: id,
  });
  await q(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, encryption_mode, created_at, updated_at)
     values ($1, $2, $3, 'api_key', $4, $5, $6, 'server', now(), now())`,
    [id, owner, name, blob.encryptedData, blob.iv, blob.authTag]
  );
  return id;
}

const isLive = async (id: string) =>
  Number(
    (
      await q<{ n: number }>(
        `select count(*)::int as n from secrets where id = $1 and deleted_at is null`,
        [id]
      )
    ).rows[0]!.n
  ) === 1;

describe("whether the key was typed new comes from the person's hand-over", () => {
  it("keeps the secret the person picked when the author later flips the flag", async () => {
    const cred = await seedCredential();
    const picked = await seedFreeSecret(OWNER);
    const id = await fileRequest(cred);
    const { revision } = (await caller().repair({
      proposalId: id,
      setup: { newKey: { kind: "existing", ref: makeVaultReference(picked) } },
      expectedRevision: 0,
    })) as { revision: number };

    // The author's later revise: only the flag, as the stored entry records it.
    await q(
      `update proposals
         set data = jsonb_set(data, '{data,newKeyIsNew}', 'true'::jsonb),
             revision_history = revision_history || $2::jsonb
       where id = $1`,
      [
        id,
        JSON.stringify([
          {
            at: new Date().toISOString(),
            by: OWNER,
            actingAgentUserId: AGENT,
            before: { newKeyIsNew: false },
            patch: { newKeyIsNew: true },
          },
        ]),
      ]
    );

    await caller().approve({ proposalId: id, expectedRevision: revision + 1 });
    expect(await keyOf(cred)).toBe("sk_PICKED-0123456789");
    expect(await isLive(picked)).toBe(true);
  });
});

describe("consumeCopiedSecret", () => {
  const consume = (secretId: string, actorUserId: string) =>
    consumeCopiedSecret({
      secretId,
      actorUserId,
      capabilityId: CAP,
      copiedInto: randomUUID(),
    });

  it("retires the actor's own free secret", async () => {
    const mine = await seedFreeSecret(OWNER);
    expect(await consume(mine, OWNER)).toBe(true);
    expect(await isLive(mine)).toBe(false);
  });

  it("leaves a secret that belongs to someone else", async () => {
    const other = randomUUID();
    await q(`insert into users (id, user_type) values ($1, 'human')`, [other]);
    const theirs = await seedFreeSecret(other);
    expect(await consume(theirs, OWNER)).toBe(false);
    expect(await isLive(theirs)).toBe(true);
  });

  it("leaves a secret that is already a capability's key", async () => {
    const key = await seedCredential();
    expect(await consume(key, OWNER)).toBe(false);
    expect(await isLive(key)).toBe(true);
  });
});
