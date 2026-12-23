/**
 * Removing a key-only source (`connectors.removeKeySource`): the source is the
 * group of one owner's hint-less keys for one capability, its row id a
 * `secrets` id. On real Postgres (PGlite).
 *
 * ── THE DEFECT ──────────────────────────────────────────────────────────────
 * 2026-12-23: removing a "google · 7b7e2d" source on the live pod answered
 * "not found". The only remove door a Sources page called,
 * `connectors.disconnect`, looks the id up in the BROKER's connection list; a
 * key is a vault secret the broker never held, so the lookup always missed.
 * `removeKeySource` takes the secret's id and removes the key through the
 * governed credential-remove door.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  beforeEach,
  afterAll,
} from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      close: () => Promise<void>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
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
  return { ...actual, db: await h.init() };
});
// Not on this path (no Nango, the owner acts): kept out of the module graph.
vi.mock("../../connectors/index.js", () => ({ resolveBroker: vi.fn() }));
vi.mock("./capability-nango-sync.js", () => ({
  syncNangoConnectionsToRegistry: vi.fn(),
  detachNangoConnectionRegistry: vi.fn(),
}));
vi.mock("../../utils/workspace-role.js", () => ({
  requirePodAdmin: vi.fn(async () => {
    throw new Error("only pod administrators");
  }),
  isPodAdmin: vi.fn(async () => false),
}));

import { SQL, isNull } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { encryptServerSide } from "@synap/database";
import { removeKeySource } from "./capability-connections.js";

/** CREATE TABLE from the drizzle definition — columns, types, literal defaults. */
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const columns = cfg.columns.map((c) => {
    let type = c.getSQLType();
    if (/vector/.test(type) || c.columnType === "PgEnumColumn") type = "text";
    let def = "";
    const d = c.default as unknown;
    if (d !== undefined && !(d instanceof SQL)) {
      if (typeof d === "string") def = ` default '${d.replace(/'/g, "''")}'`;
      else if (typeof d === "number" || typeof d === "boolean")
        def = ` default ${d}`;
      else if (type.endsWith("[]")) def = ` default '{}'`;
      else def = ` default '${JSON.stringify(d).replace(/'/g, "''")}'::jsonb`;
    } else if (type.startsWith("timestamp") && c.hasDefault) {
      def = " default now()";
    } else if (c.primary && type === "uuid") {
      def = " default gen_random_uuid()";
    }
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}${def}`;
  });
  return `create table "${cfg.name}" (${columns.join(", ")});`;
}

let db: any;

const OWNER = randomUUID();
const OTHER = randomUUID();
let CAP: string;

async function seedKey(p: {
  userId?: string;
  capabilityId?: string;
  accountHint?: string | null;
  isDefault?: boolean;
  isPodWide?: boolean;
}): Promise<string> {
  const id = randomUUID();
  const blob = encryptServerSide("k", {
    column: "secrets.encrypted_data",
    rowId: id,
  });
  await db.insert(schema.secrets).values({
    id,
    userId: p.userId ?? OWNER,
    name: "google",
    type: "api_key",
    encryptedData: blob.encryptedData,
    iv: blob.iv,
    authTag: blob.authTag,
    encryptionMode: "server",
    capabilityId: p.capabilityId ?? CAP,
    accountHint: p.accountHint ?? null,
    isDefault: p.isDefault ?? false,
    isPodWide: p.isPodWide ?? false,
  });
  return id;
}

async function live(): Promise<string[]> {
  const rows = await db
    .select({ id: schema.secrets.id })
    .from(schema.secrets)
    .where(isNull(schema.secrets.deletedAt));
  return rows.map((r: { id: string }) => r.id).sort();
}

beforeAll(async () => {
  db = await h.init();
  for (const t of [
    schema.secrets,
    schema.secretAuditLog,
    schema.secretUsages,
  ]) {
    await h.client!.exec(ddlFor(t as unknown as PgTable));
  }
});

afterAll(async () => {
  await h.client?.close();
});

beforeEach(async () => {
  for (const t of ["secrets", "secret_audit_log", "secret_usages"]) {
    await h.client!.exec(`delete from "${t}";`);
  }
  CAP = randomUUID();
});

describe("removeKeySource", () => {
  it("removes every key of the owner's group, named by the row's id, and leaves others", async () => {
    const clientId = await seedKey({ isDefault: true });
    const clientSecret = await seedKey({});
    const otherOwner = await seedKey({ userId: OTHER });
    const otherCap = await seedKey({ capabilityId: randomUUID() });

    const out = await removeKeySource({
      sourceId: clientId,
      actorUserId: OWNER,
    });

    expect(out).toEqual({ ok: true, removed: 2 });
    expect(await live()).toEqual([otherOwner, otherCap].sort());
    expect(await live()).not.toContain(clientSecret);
    const audit = await db.select().from(schema.secretAuditLog);
    expect(audit.map((a: { action: string }) => a.action)).toEqual([
      "deleted",
      "deleted",
    ]);
  });

  it("an id that is no live hint-less key is not_found, and a second remove too", async () => {
    const key = await seedKey({});
    const brokerAccount = await seedKey({ accountHint: "nango-conn-1" });
    expect(
      await removeKeySource({ sourceId: randomUUID(), actorUserId: OWNER })
    ).toEqual({ ok: false, reason: "not_found" });
    // A broker account is `connectors.disconnect`'s, never this door's.
    expect(
      await removeKeySource({ sourceId: brokerAccount, actorUserId: OWNER })
    ).toEqual({ ok: false, reason: "not_found" });
    await removeKeySource({ sourceId: key, actorUserId: OWNER });
    expect(
      await removeKeySource({ sourceId: key, actorUserId: OWNER })
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await live()).toEqual([brokerAccount]);
  });

  it("another member who is not a pod admin is refused and nothing is removed", async () => {
    const a = await seedKey({});
    const b = await seedKey({});
    await expect(
      removeKeySource({ sourceId: a, actorUserId: OTHER })
    ).rejects.toThrow(/pod administrators/);
    expect(await live()).toEqual([a, b].sort());
  });
});
