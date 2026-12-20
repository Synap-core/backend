/**
 * What each connection may reach, through the real procedures, on real
 * Postgres (PGlite):
 *   - `connectors.allConnections` returns the stored granted scopes
 *     (`scopes`, `scopesSource`, `scopesReadAt`) read from `secrets` — the
 *     value arrives, not only the key;
 *   - `connectors.connections` (the post-OAuth refetch) refreshes scopes on a
 *     SELF-HOSTED pod only: a CP-managed pod learns them from the CP's poke.
 *
 * The refresh's own rules are pinned by `connection-scopes.pglite.test.ts`;
 * here it is a recorder.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
    },
    db: null as unknown,
    resolved: null as unknown,
    refreshUnread: vi.fn(async (..._args: unknown[]) => [] as unknown[]),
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
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => true,
}));
vi.mock("../connectors/index.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isControlPlaneBrokered: () => false,
  resolveBroker: vi.fn(async () => h.resolved),
}));
vi.mock(
  "../services/event-sync/connection-sync.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getConnectionSyncStatus: vi.fn(async () => []),
  })
);
vi.mock(
  "../services/capabilities/capability-provider-resolution.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveCapabilityNangoProviderKeys: vi.fn(async () => ["github"]),
  })
);
vi.mock("../services/capabilities/connection-scopes.js", () => ({
  refreshUnreadConnectionScopes: h.refreshUnread,
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { SQL } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { connectorsRouter } from "./connectors-trpc.js";
import { resolveCapabilityNangoProviderKeys } from "../services/capabilities/capability-provider-resolution.js";
import { getConnectionSyncStatus } from "../services/event-sync/connection-sync.js";
import type { Context } from "../types/context.js";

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

const caller = () =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId: "user-1",
  } as unknown as Context);

async function seed(p: {
  hint: string;
  scopes: string[] | null;
  readAt: Date | null;
  capabilityId?: string;
}): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, capability_id, account_hint, granted_scopes, scopes_source, scopes_read_at)
     values ($1, 'user-1', 'conn', 'api_key', '', '', '', $2, $3, $4, $5, $6)`,
    [
      id,
      p.capabilityId ?? randomUUID(),
      p.hint,
      p.scopes,
      p.scopes ? "granted" : null,
      p.readAt,
    ]
  );
  return id;
}

async function seedCapability(name: string): Promise<string> {
  const id = randomUUID();
  await h.client!.query(
    `insert into capabilities (id, created_by, name) values ($1, 'user-1', $2)`,
    [id, name]
  );
  return id;
}

beforeEach(async () => {
  await h.init();
  await h.client!.exec(`drop table if exists "secrets";`);
  await h.client!.exec(`drop table if exists "capabilities";`);
  await h.client!.exec(`drop table if exists "tools";`);
  await h.client!.exec(`drop table if exists "links";`);
  await h.client!.exec(ddlFor(schema.secrets as unknown as PgTable));
  await h.client!.exec(ddlFor(schema.capabilities as unknown as PgTable));
  await h.client!.exec(ddlFor(schema.tools as unknown as PgTable));
  await h.client!.exec(ddlFor(schema.links as unknown as PgTable));
  vi.mocked(getConnectionSyncStatus).mockImplementation(async () => []);
  h.refreshUnread.mockClear();
  vi.mocked(resolveCapabilityNangoProviderKeys).mockImplementation(async () => [
    "github",
  ]);
});

describe("connectors.allConnections — what each connection may reach", () => {
  it("returns the stored granted scopes and when they were read", async () => {
    const readAt = new Date("2026-12-07T10:00:00.000Z");
    await seed({ hint: "listed", scopes: ["repo", "read:org"], readAt });
    await seed({ hint: "none", scopes: null, readAt });
    await seed({ hint: "unread", scopes: null, readAt: null });

    const rows = await caller().allConnections();
    const by = new Map(rows.map((r) => [r.connectionId, r]));
    expect(by.get("listed")).toMatchObject({
      scopes: ["repo", "read:org"],
      scopesSource: "granted",
      scopesReadAt: readAt,
    });
    // Read, none reported: null scopes WITH a read time.
    expect(by.get("none")).toMatchObject({
      scopes: null,
      scopesSource: null,
      scopesReadAt: readAt,
    });
    // Never read: no read time either.
    expect(by.get("unread")).toMatchObject({
      scopes: null,
      scopesReadAt: null,
    });
  });
});

describe("connectors.allConnections — each row is named by its tool", () => {
  it("names every row by its capability, a connection no broker holds included", async () => {
    const github = await seedCapability("GitHub");
    const stripe = await seedCapability("Stripe");
    // Stripe connects with an API key: no broker provider resolves for it.
    vi.mocked(resolveCapabilityNangoProviderKeys).mockImplementation(
      async (capabilityId: string) =>
        capabilityId === stripe ? [] : ["github"]
    );
    await seed({
      hint: "gh",
      scopes: null,
      readAt: null,
      capabilityId: github,
    });
    await seed({
      hint: "key",
      scopes: null,
      readAt: null,
      capabilityId: stripe,
    });
    await seed({ hint: "gone", scopes: null, readAt: null });

    const rows = await caller().allConnections();
    const by = new Map(rows.map((r) => [r.connectionId, r]));
    expect(by.get("gh")).toMatchObject({
      capabilityId: github,
      capabilityName: "GitHub",
      providerId: "github",
    });
    expect(by.get("key")).toMatchObject({
      capabilityId: stripe,
      capabilityName: "Stripe",
      providerId: null,
    });
    // Its capability row is gone: nothing to name it by, said as null.
    expect(by.get("gone")?.capabilityName).toBeNull();
  });
});

/** A tool of `capabilityId`, as an install links it (`member_of`). */
async function seedTool(
  capabilityId: string,
  name: string,
  metadata: Record<string, unknown> = {}
): Promise<void> {
  const toolId = randomUUID();
  await h.client!.query(
    `insert into tools (id, name, kind, created_by, metadata) values ($1, $2, 'external', 'user-1', $3::jsonb)`,
    [toolId, name, JSON.stringify(metadata)]
  );
  await h.client!.query(
    `insert into links (from_type, from_id, to_type, to_id, link_type) values ('tool', $1, 'capability', $2, 'member_of')`,
    [toolId, capabilityId]
  );
}

describe("connectors.allConnections — named by the service the person knows (defect 6)", () => {
  it("never the broker: Google for the Nango pack, LinkedIn for the Unipile tool", async () => {
    const google = await seedCapability("Nango — Google Workspace");
    const unipile = await seedCapability("Unipile — Messaging & LinkedIn");
    await seedTool(google, "google");
    await seedTool(unipile, "unipile_linkedin", { service: "linkedin" });
    vi.mocked(resolveCapabilityNangoProviderKeys).mockImplementation(
      async (capabilityId: string) =>
        capabilityId === google ? ["google"] : []
    );
    await seed({ hint: "g", scopes: null, readAt: null, capabilityId: google });
    await seed({
      hint: "u",
      scopes: null,
      readAt: null,
      capabilityId: unipile,
    });

    const rows = await caller().allConnections();
    const by = new Map(rows.map((r) => [r.connectionId, r]));
    expect(by.get("g")?.sourceName).toBe("Google");
    expect(by.get("u")?.sourceName).toBe("LinkedIn");
    for (const r of rows) {
      expect(r.sourceName).not.toMatch(/nango|unipile/i);
    }
  });

  it("a connection whose tool was removed is named, flagged an orphan, and kept", async () => {
    await seed({ hint: "gone", scopes: null, readAt: null });
    const rows = await caller().allConnections();
    const gone = rows.find((r) => r.connectionId === "gone")!;
    expect(gone).toMatchObject({
      capabilityName: null,
      orphan: true,
      sourceName: "A connection whose tool was removed",
      ownedByCaller: true,
    });
  });
});

describe("connectors.allConnections — an error says why (defect 8)", () => {
  const status = (over: Record<string, unknown>) =>
    ({
      provider: "google",
      sourceName: "Google",
      workspaceId: null,
      kind: "event",
      enabled: true,
      profileSlugs: ["event"],
      openableProfileSlugs: [],
      keepSyncing: { enabled: false, available: false },
      ...over,
    }) as never;

  it("a failed enabled kind makes the row an error carrying its remedy; a disabled kind's stale failure does not", async () => {
    const google = await seedCapability("Google Workspace");
    vi.mocked(resolveCapabilityNangoProviderKeys).mockImplementation(
      async () => ["google"]
    );
    const failing = await seed({
      hint: "failing",
      scopes: null,
      readAt: null,
      capabilityId: google,
    });
    const quiet = await seed({
      hint: "quiet",
      scopes: null,
      readAt: null,
      capabilityId: google,
    });
    vi.mocked(getConnectionSyncStatus).mockImplementation(async () => [
      status({
        connectionId: failing,
        phase: "failed",
        error: "invalid_grant",
        failure: { errorClass: "auth", remedy: "reconnect" },
      }),
      status({
        connectionId: failing,
        kind: "contact",
        phase: "failed",
        error: "boom",
        failure: { errorClass: "unknown", remedy: "our_bug" },
      }),
      // Turned off, with a failure from before: history, not the state.
      status({
        connectionId: quiet,
        enabled: false,
        phase: "failed",
        error: "old",
        failure: { errorClass: "unknown", remedy: "our_bug" },
      }),
    ]);

    const rows = await caller().allConnections();
    const by = new Map(rows.map((r) => [r.connectionId, r]));
    // The most pressing remedy: reconnecting unblocks every kind.
    expect(by.get("failing")).toMatchObject({
      status: "error",
      failure: { remedy: "reconnect" },
    });
    expect(by.get("quiet")).toMatchObject({ status: "active", failure: null });
  });
});

describe("connectors.connections — the post-OAuth refetch", () => {
  const brokerOf = (mode: "cp" | "local") => ({
    ok: true,
    source: "vault",
    broker: {
      mode,
      listConnectionsResult: async () => ({ ok: true, connections: [] }),
    },
  });

  it("a self-hosted pod refreshes the caller's unread scopes", async () => {
    h.resolved = brokerOf("local");
    await caller().connections({});
    expect(h.refreshUnread).toHaveBeenCalledTimes(1);
    expect(h.refreshUnread.mock.calls[0]![1]).toBe("user-1");
  });

  it("a CP-managed pod does not: the CP's poke carries the news", async () => {
    h.resolved = brokerOf("cp");
    await caller().connections({});
    expect(h.refreshUnread).not.toHaveBeenCalled();
  });

  it("a refresh that fails never fails the list", async () => {
    h.resolved = brokerOf("local");
    h.refreshUnread.mockRejectedValueOnce(new Error("db down"));
    await expect(caller().connections({})).resolves.toEqual([]);
  });
});
