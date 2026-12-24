/**
 * What a connection may reach, stored on its registry row: on real Postgres
 * (PGlite), through the real writer and the real mirror.
 *
 * The claims, each read back from `secrets`:
 *   - the FIRST mirror of a connection stores its granted scopes (the seam:
 *     broker by-id answer → `syncNangoConnectionsToRegistry` → the row);
 *   - a re-authorisation's read replaces them;
 *   - a failed read, an absent connection, or a broker that does not say keeps
 *     the stored value; a provider that names none stores NULL, never `[]`;
 *   - the self-hosted refresh reads only unread or day-old rows, never a
 *     source row, at most a batch per call.
 *
 * The broker is a fake `ConnectionBroker` (its parsing is pinned by
 * `granted-scopes.test.ts` and the two connectors' tests).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "ab".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
    },
    db: null as unknown,
    broker: null as unknown,
    providerKeys: ["github"] as string[],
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
vi.mock("../../connectors/index.js", () => ({
  resolveBroker: vi.fn(async () => ({ ok: true, broker: h.broker })),
}));
vi.mock("../../connectors/CpBrokerConnector.js", () => ({
  BrokerConnectionNotFoundError: class extends Error {},
}));
vi.mock("../../connectors/stale-connections.js", () => ({
  staleConnectionIds: vi.fn(() => []),
}));
vi.mock("./capability-provider-resolution.js", () => ({
  resolveCapabilityNangoProviderKeys: vi.fn(async () => h.providerKeys),
}));
vi.mock("../event-sync/connection-sync.js", () => ({
  enqueueConnectionSync: vi.fn(async () => undefined),
}));
vi.mock("../event-sync/sync-state-store.js", () => ({
  clearConnectionSyncState: vi.fn(),
  findApprovedConnectionImport: vi.fn(),
  resolveSyncTool: vi.fn(),
}));
vi.mock("../focus-sessions/provide-connect.js", () => ({
  answerPendingProvideConnects: vi.fn(async () => undefined),
}));
vi.mock("../proposals/auto-apply-failed.js", () => ({
  applyRequestsWaitingOnConnection: vi.fn(async () => undefined),
}));

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import type {
  BrokerConnectionResult,
  ConnectionBroker,
} from "../../connectors/ConnectionBroker.js";
import {
  refreshConnectionScopes,
  refreshUnreadConnectionScopes,
  SCOPES_REREAD_AFTER_MS,
  SCOPES_REREAD_BATCH,
} from "./connection-scopes.js";
import { syncNangoConnectionsToRegistry } from "./capability-nango-sync.js";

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

const USER = "user-1";

/** A broker whose by-id read answers `next` (and records each call). */
function fakeBroker(
  answer: (connectionId: string) => BrokerConnectionResult,
  mode: "cp" | "local" = "local"
): ConnectionBroker & { reads: string[] } {
  const reads: string[] = [];
  return {
    mode,
    reads,
    getConnectionResult: vi.fn(async (_u: string, _p: string, id: string) => {
      reads.push(id);
      return answer(id);
    }),
  } as unknown as ConnectionBroker & { reads: string[] };
}

const connection = (
  connectionId: string,
  grantedScopes: string[] | null | undefined
): BrokerConnectionResult => ({
  ok: true,
  connection: {
    connectionId,
    provider: "github",
    userId: USER,
    createdAt: null,
    grantedScopes,
  },
});

async function freshTables(): Promise<void> {
  await h.init();
  await h.client!.exec(`drop table if exists "secrets";`);
  await h.client!.exec(ddlFor(schema.secrets as unknown as PgTable));
}

async function seedRow(p: {
  hint: string;
  scopes?: string[] | null;
  readAt?: Date | null;
  capabilityId?: string;
}): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, capability_id, account_hint, granted_scopes, scopes_source, scopes_read_at)
     values ($1, $2, 'conn', 'api_key', '', '', '', $3, $4, $5, $6, $7)`,
    [
      id,
      USER,
      p.capabilityId ?? randomUUID(),
      p.hint,
      p.scopes ?? null,
      p.scopes ? "granted" : null,
      p.readAt ?? null,
    ]
  );
  return id;
}

async function stored(id: string) {
  const { rows } = await h.client!.query(
    `select granted_scopes, scopes_source, scopes_read_at from secrets where id = $1`,
    [id]
  );
  return rows[0] as {
    granted_scopes: string[] | null;
    scopes_source: string | null;
    scopes_read_at: Date | null;
  };
}

const refresh = (broker: ConnectionBroker, id: string, hint: string) =>
  refreshConnectionScopes({
    broker,
    registryConnectionId: id,
    userId: USER,
    providerConfigKey: "github",
    brokerConnectionId: hint,
  });

beforeEach(async () => {
  await freshTables();
  h.providerKeys = ["github"];
});

describe("the first mirror of a connection stores its granted scopes", () => {
  it("a new connection's row carries the scopes its provider granted", async () => {
    h.broker = fakeBroker((id) => connection(id, ["repo", "read:org"]));
    await syncNangoConnectionsToRegistry(randomUUID(), USER, [
      {
        connectionId: "nango-1",
        provider: "github",
        userId: USER,
        createdAt: null,
      },
    ]);
    const { rows } = await h.client!.query(
      `select granted_scopes, scopes_source, scopes_read_at from secrets where account_hint = 'nango-1'`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].granted_scopes).toEqual(["repo", "read:org"]);
    expect(rows[0].scopes_source).toBe("granted");
    expect(rows[0].scopes_read_at).not.toBeNull();
  });

  it("a failed first read still mirrors the connection, its scopes unread (NULL)", async () => {
    h.broker = fakeBroker(() => ({
      ok: false,
      reason: "unreachable",
      error: "timeout",
    }));
    await syncNangoConnectionsToRegistry(randomUUID(), USER, [
      {
        connectionId: "nango-2",
        provider: "github",
        userId: USER,
        createdAt: null,
      },
    ]);
    const { rows } = await h.client!.query(
      `select granted_scopes, scopes_read_at from secrets where account_hint = 'nango-2'`
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].granted_scopes).toBeNull();
    expect(rows[0].scopes_read_at).toBeNull();
  });
});

describe("refreshConnectionScopes", () => {
  it("a re-authorisation's read replaces the stored scopes", async () => {
    const id = await seedRow({
      hint: "c",
      scopes: ["repo"],
      readAt: new Date("2026-12-01T00:00:00Z"),
    });
    const outcome = await refresh(
      fakeBroker(() => connection("c", ["repo", "workflow"])),
      id,
      "c"
    );
    expect(outcome).toEqual({ status: "stored", scopes: ["repo", "workflow"] });
    const row = await stored(id);
    expect(row.granted_scopes).toEqual(["repo", "workflow"]);
    expect(row.scopes_read_at!.getTime()).toBeGreaterThan(
      new Date("2026-12-01T00:00:00Z").getTime()
    );
  });

  it("a failed read keeps the stored scopes", async () => {
    const readAt = new Date("2026-12-01T00:00:00Z");
    const id = await seedRow({ hint: "c", scopes: ["repo"], readAt });
    for (const reason of [
      "unreachable",
      "needs_reauth",
      "malformed",
    ] as const) {
      const outcome = await refresh(
        fakeBroker(() => ({ ok: false, reason, error: "x" })),
        id,
        "c"
      );
      expect(outcome).toEqual({ status: "failed", reason });
    }
    // A broker that throws is a failed read too.
    const throwing = {
      getConnectionResult: vi.fn(async () => {
        throw new Error("socket hang up");
      }),
    } as unknown as ConnectionBroker;
    expect((await refresh(throwing, id, "c")).status).toBe("failed");
    const row = await stored(id);
    expect(row.granted_scopes).toEqual(["repo"]);
    expect(row.scopes_read_at!.getTime()).toBe(readAt.getTime());
  });

  it("an absent connection, or a broker that does not say, keeps them too", async () => {
    const id = await seedRow({
      hint: "c",
      scopes: ["repo"],
      readAt: new Date(),
    });
    expect(
      await refresh(
        fakeBroker(() => ({ ok: true, connection: null })),
        id,
        "c"
      )
    ).toEqual({ status: "absent" });
    expect(
      await refresh(
        fakeBroker(() => connection("c", undefined)),
        id,
        "c"
      )
    ).toEqual({ status: "not_said" });
    expect((await stored(id)).granted_scopes).toEqual(["repo"]);
  });

  it("a provider that names none stores NULL with the read time — never []", async () => {
    const id = await seedRow({ hint: "c", scopes: ["repo"], readAt: null });
    expect(
      await refresh(
        fakeBroker(() => connection("c", null)),
        id,
        "c"
      )
    ).toEqual({ status: "stored", scopes: null });
    const row = await stored(id);
    expect(row.granted_scopes).toBeNull();
    expect(row.scopes_source).toBeNull();
    expect(row.scopes_read_at).not.toBeNull();

    const other = await seedRow({ hint: "d", readAt: null });
    await refresh(
      fakeBroker(() => connection("d", [])),
      other,
      "d"
    );
    expect((await stored(other)).granted_scopes).toBeNull();
  });

  it("never writes another user's row", async () => {
    const id = await seedRow({ hint: "c", scopes: ["repo"], readAt: null });
    await refreshConnectionScopes({
      broker: fakeBroker(() => connection("c", ["admin"])),
      registryConnectionId: id,
      userId: "someone-else",
      providerConfigKey: "github",
      brokerConnectionId: "c",
    });
    expect((await stored(id)).granted_scopes).toEqual(["repo"]);
  });
});

describe("refreshUnreadConnectionScopes (self-hosted, post-OAuth read)", () => {
  it("reads unread and day-old rows; skips fresh and source rows", async () => {
    const now = new Date("2026-12-07T12:00:00Z");
    const unread = await seedRow({ hint: "unread" });
    const stale = await seedRow({
      hint: "stale",
      scopes: ["repo"],
      readAt: new Date(now.getTime() - SCOPES_REREAD_AFTER_MS - 1000),
    });
    const fresh = await seedRow({
      hint: "fresh",
      scopes: ["repo"],
      readAt: new Date(now.getTime() - 60_000),
    });
    await seedRow({ hint: "storybook:acme/app" });

    const broker = fakeBroker((id) => connection(id, ["user"]));
    await refreshUnreadConnectionScopes(broker, USER, now);
    expect(broker.reads.sort()).toEqual(["stale", "unread"]);
    expect((await stored(unread)).granted_scopes).toEqual(["user"]);
    expect((await stored(stale)).granted_scopes).toEqual(["user"]);
    expect((await stored(fresh)).granted_scopes).toEqual(["repo"]);
  });

  it("a capability with no broker provider is not read", async () => {
    await seedRow({ hint: "vault-row" });
    h.providerKeys = [];
    const broker = fakeBroker((id) => connection(id, ["user"]));
    expect(await refreshUnreadConnectionScopes(broker, USER)).toEqual([]);
    expect(broker.reads).toEqual([]);
  });

  it("reads at most one batch per call", async () => {
    for (let i = 0; i < SCOPES_REREAD_BATCH + 3; i++) {
      await seedRow({ hint: `c-${i}` });
    }
    const broker = fakeBroker((id) => connection(id, ["user"]));
    await refreshUnreadConnectionScopes(broker, USER);
    expect(broker.reads).toHaveLength(SCOPES_REREAD_BATCH);
  });
});
