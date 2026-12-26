/**
 * `connectors.connection` through the real procedure on real Postgres (PGlite):
 * one read for each kind (account, key, webhook, feed), a key's `usedBy` (the
 * tool whose credential points at it), the caller's moves per kind and state,
 * another member's connection NOT_FOUND, and a failed `usedBy` read reported
 * as `unavailable`, never as an empty list.
 *
 * Stubbed: the pod-admin probe (a set of ids), the sync door, the CP code-host
 * read. NOT COVERED: pod-admin rendering.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
    },
    db: null as unknown,
    admins: new Set<string>(),
    enrollment: null as null | { podId: string },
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
  return {
    ...actual,
    db: await h.init(),
    getDb: async () => h.init(),
    readPodEnrollment: () => h.enrollment,
    // Uses the package's own pool, not this database.
    retireConnectionRules: async () => {},
  };
});
vi.mock("../services/github/code-host.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  readCodeHostConnections: vi.fn(),
}));
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock(
  "../services/event-sync/connection-sync.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    getConnectionSyncStatus: vi.fn(async () => []),
  })
);
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { readConnection } from "../services/sources/read-connection.js";
import { connectorsRouter } from "./connectors-trpc.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { getConnectionSyncStatus } from "../services/event-sync/connection-sync.js";
import { readCodeHostConnections } from "../services/github/code-host.js";
import type { Context } from "../types/context.js";
import { AccessContext } from "../access/index.js";
import { disconnectOwnedConnection } from "../services/capabilities/capability-nango-sync.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const MEMBER = randomUUID();
const ADMIN = randomUUID();
const OTHER = randomUUID();
const CAP = randomUUID();
const TOOL = randomUUID();
const KEY = randomUUID();
const ACCT = randomUUID();
const THEIRS = randomUUID();
const HOOK = randomUUID();
const FEED = randomUUID();
const W1 = randomUUID();

const caller = (userId: string) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as unknown as Context);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [MEMBER, ADMIN, OTHER]) {
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [u]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'W1', $2, '{}'::jsonb)`,
    [W1, MEMBER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'owner')`,
    [W1, MEMBER]
  );
  await q(
    `insert into capabilities (id, created_by, name) values ($1, $2, 'Cal.com')`,
    [CAP, MEMBER]
  );
  await q(
    `insert into tools (id, name, created_by, status, metadata, credential_ref) values ($1, 'cal_com', $2, 'active', '{"sync":{"kinds":{"booking":{"arrival":"push"}}}}'::jsonb, $3)`,
    [TOOL, MEMBER, `vault://${KEY}`]
  );
  await q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values (gen_random_uuid(), $1, 'tool', $2, 'capability', $3, 'member_of')`,
    [MEMBER, TOOL, CAP]
  );
  // a key (no account hint), an account (hint), another member's account
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, account_hint, last_accessed_at) values
       ($1, $4, 'API key', 'api_key', $5, null, '2026-12-20T10:00:00Z'),
       ($2, $4, 'conn', 'api_key', $5, 'me@x.test', null),
       ($3, $6, 'conn', 'api_key', $5, 'you@x.test', null)`,
    [KEY, ACCT, THEIRS, MEMBER, CAP, OTHER]
  );
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, event_types, secret, active) values ($1, $2, $3, 'Own hook', 'inbound', '{}', 'sek', true)`,
    [HOOK, MEMBER, W1]
  );
  await q(
    `insert into source_configs (id, user_id, workspace_id, provider_type, name, config, enabled, metadata) values ($1, $2, null, 'rss-direct', 'A feed', '{"url":"https://example.com/f.xml"}'::jsonb, true, '{}'::jsonb)`,
    [FEED, ADMIN]
  );
}, 120_000);

let acctState: "live" | "needs_you" = "live";

beforeEach(() => {
  h.admins.clear();
  acctState = "live";
  vi.mocked(readCodeHostConnections).mockReset();
  vi.mocked(readCodeHostConnections).mockResolvedValue({
    connected: false,
    connections: [],
  } as never);
  vi.mocked(getConnectionSyncStatus).mockReset();
  vi.mocked(getConnectionSyncStatus).mockImplementation((async () => [
    {
      provider: "cal",
      connectionId: ACCT,
      kind: "mail",
      enabled: true,
      phase: acctState === "live" ? "synced" : "not_connected",
      lastRunAt: "2026-12-21T10:00:00.000Z",
    },
  ]) as never);
});

describe("connectors.connection: one read for every kind", () => {
  it("an account: its row, its capability and tool as usedBy, the moves of a healthy account", async () => {
    const r = await caller(MEMBER).connection({ id: ACCT });
    expect(r.connection.kind).toBe("account");
    expect(r.connection.account).toBe("me@x.test");
    expect(r.actions).toEqual(["refresh", "pause", "disconnect"]);
    expect(r.usedBy).toEqual({
      status: "ok",
      items: expect.arrayContaining([
        { id: CAP, name: "Cal.com", kind: "capability" },
        { id: TOOL, name: "cal_com", kind: "tool" },
      ]),
    });
    expect(r.service.key).toBeTruthy();
  });

  it("a broken account offers Reconnect", async () => {
    acctState = "needs_you";
    const r = await caller(MEMBER).connection({ id: ACCT });
    expect(r.connection.state).toBe("needs_you");
    expect(r.actions).toEqual(["reconnect", "disconnect"]);
  });

  it("a key: the tool whose credential points at it is usedBy, and its last use shows", async () => {
    const r = await caller(MEMBER).connection({ id: KEY });
    expect(r.connection.kind).toBe("key");
    expect(r.actions).toEqual(["remove"]);
    expect(r.lastUsedAt).toBe("2026-12-20T10:00:00.000Z");
    expect(r.usedBy.status).toBe("ok");
    if (r.usedBy.status === "ok")
      expect(r.usedBy.items).toContainEqual({
        id: TOOL,
        name: "cal_com",
        kind: "tool",
      });
  });

  it("a webhook: only a pod admin may rotate, pause or remove it", async () => {
    const asMember = await caller(MEMBER).connection({ id: HOOK });
    expect(asMember.connection.kind).toBe("webhook");
    expect(asMember.actions).toEqual([]);
    h.admins.add(MEMBER);
    const asAdmin = await caller(MEMBER).connection({ id: HOOK });
    expect(asAdmin.actions).toEqual(["adopt", "rotate", "pause", "remove"]);
    expect(asAdmin.inboundService).toBeNull();
  });

  it("adopt is offered only on a hook no service claimed: gone after it is GitHub's, never for a member", async () => {
    h.admins.add(MEMBER);
    await q(
      `update webhook_subscriptions set service = 'github' where id = $1`,
      [HOOK]
    );
    try {
      const marked = await caller(MEMBER).connection({ id: HOOK });
      expect(marked.inboundService).toBe("github");
      expect(marked.actions).toEqual(["rotate", "pause", "remove"]);
    } finally {
      await q(`update webhook_subscriptions set service = null where id = $1`, [
        HOOK,
      ]);
    }
    h.admins.clear();
    const asMember = await caller(MEMBER).connection({ id: HOOK });
    expect(asMember.actions).not.toContain("adopt");
  });

  it("a feed is a pod-level source: its owner, a pod admin, may remove it; a member does not see it", async () => {
    h.admins.add(ADMIN);
    const r = await caller(ADMIN).connection({ id: FEED });
    expect(r.connection.kind).toBe("feed");
    expect(r.actions).toEqual(["remove"]);
    expect(r.usedBy).toEqual({ status: "ok", items: [] });
    h.admins.clear();
    await expect(caller(MEMBER).connection({ id: FEED })).rejects.toMatchObject(
      { code: "NOT_FOUND" }
    );
  });
});

describe("connectors.connection: access", () => {
  it("another member's connection is NOT_FOUND, never forbidden", async () => {
    await expect(
      caller(MEMBER).connection({ id: THEIRS })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("an id that does not exist is NOT_FOUND", async () => {
    await expect(
      caller(MEMBER).connection({ id: randomUUID() })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("a pod admin reads a member's connection, with no move on it", async () => {
    h.admins.add(ADMIN);
    const r = await caller(ADMIN).connection({ id: THEIRS });
    expect(r.connection.id).toBe(THEIRS);
    expect(r.actions).toEqual([]);
  });
});

describe("connectors.connection: what a disconnect names, and whose it is", () => {
  it("the owner gets the broker's id and every registry id; an admin gets neither move nor id", async () => {
    const own = await caller(MEMBER).connection({ id: ACCT });
    expect(own.disconnectId).toBe("me@x.test");
    expect(own.connectionIds).toEqual([ACCT]);
    expect(own.connection.ownedByCaller).toBe(true);
    h.admins.add(ADMIN);
    const theirs = await caller(ADMIN).connection({ id: THEIRS });
    expect(theirs.disconnectId).toBeNull();
    expect(theirs.connection.ownerName).toBe(`${OTHER}@x.test`);
    expect(theirs.connection.account).toBe("you@x.test");
  });
});

describe("disconnecting a connection the broker no longer has", () => {
  const broker = (answer: unknown) =>
    ({
      listConnectionsResult: async () => answer,
      revokeConnection: async () => {
        throw new Error("nothing to revoke");
      },
    }) as never;
  const MINE = randomUUID();
  const NOT_MINE = randomUUID();
  const live = async (id: string) =>
    (await q(`select deleted_at from secrets where id = $1`, [id])).rows[0]!
      .deleted_at === null;

  beforeAll(async () => {
    await q(
      `insert into secrets (id, user_id, name, type, capability_id, account_hint) values
         ($1, $3, 'conn', 'api_key', $5, 'ghost'), ($2, $4, 'conn', 'api_key', $5, 'ghost')`,
      [MINE, NOT_MINE, MEMBER, OTHER, CAP]
    );
  });

  it("a FAILED list removes nothing", async () => {
    const out = await disconnectOwnedConnection({
      broker: broker({ ok: false, reason: "unreachable", error: "down" }),
      userId: MEMBER,
      connectionId: "ghost",
    });
    expect(out).toMatchObject({ ok: false, reason: "list_failed" });
    expect(await live(MINE)).toBe(true);
  });

  it("a list without it removes the caller's own row, never another's", async () => {
    const input = {
      broker: broker({ ok: true, connections: [] }),
      userId: MEMBER,
      connectionId: "ghost",
    };
    expect(await disconnectOwnedConnection(input)).toMatchObject({
      ok: true,
      alreadyGone: true,
    });
    expect(await live(MINE)).toBe(false);
    expect(await live(NOT_MINE)).toBe(true);
    // Nothing of the caller's matches any more.
    expect(await disconnectOwnedConnection(input)).toMatchObject({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("connectors.connection: a failed section", () => {
  it("a usedBy read that throws is `unavailable`, not an empty list", async () => {
    const r = await readConnection(
      {
        id: KEY,
        userId: MEMBER,
        scope: {
          access: AccessContext.from({
            authenticated: true,
            userId: MEMBER,
            session: { id: "s" },
          } as never),
          signedInPerson: true,
        },
      },
      undefined,
      async () => {
        throw new Error("db down");
      }
    );
    expect(r.usedBy).toEqual({ status: "unavailable" });
    expect(r.connection.id).toBe(KEY);
  });
});
