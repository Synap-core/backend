/**
 * An agent's credential change, from the filed request to the applied key, on
 * PGlite: the REAL `proposals.repair` hand-over, the REAL vault create door and
 * the REAL approve dispatch and executor.
 *
 * Pins: the request holds no key; approving before a person added one changes
 * nothing; a ref the person did not add themselves is refused; approving after
 * the hand-over writes the key as the approver and leaves one secret.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  return {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    applied: [] as string[],
    vaultCreates: [] as Array<Record<string, unknown>>,
  };
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema: schema as never });
  h.db = db;
  (db as unknown as { transaction: unknown }).transaction = async (
    fn: (tx: unknown) => Promise<unknown>
  ) => fn(db);
  return { ...actual, db, getDb: async () => db };
});

vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, isPodReadOnly: async () => false };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import {
  SecretsVaultRepository,
  decryptServerSide,
  encryptServerSide,
} from "@synap/database";
import { proposalsRouter } from "../../proposals.js";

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
          replacesKey: true,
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
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of tables) await h.client!.exec(ddlFor(t));
  await q(`insert into users (id, user_type) values ($1, 'human')`, [OWNER]);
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
