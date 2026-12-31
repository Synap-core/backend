/**
 * `connectors.sources` `services`: ONE entry per service, each way in a
 * connection of it (Sources R2a), through the real procedure on PGlite.
 *
 * Covers: two accounts of one service are one entry with two account
 * connections; a key joins its service and is named from its package, never
 * its vault name; a hand-made webhook named "GitHub changes" joins GitHub; a
 * hook naming no service is its own address entry; a member sees only what
 * the rows already showed them (grouping widens nothing).
 *
 * Stubbed as in the sibling test: pod-admin probe, sync door, CP code-host read.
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

import { connectorsRouter } from "./connectors-trpc.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { readCodeHostConnections } from "../services/github/code-host.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const MEMBER = randomUUID();
const OTHER = randomUUID();
const ADMIN = randomUUID();
const W1 = randomUUID();
const W2 = randomUUID();
const CAP_LINEAR = randomUUID();
const ACC_BROKER = randomUUID();
const HOOK_REGRESSION = randomUUID();
const HOOK_LINEAR = randomUUID();
const CAP_GOOGLE = randomUUID(); // the account package, named "Google"
const CAP_SHEETS = randomUUID(); // a key package whose tool names google
const TOOL_SHEETS = randomUUID();
const ACC_A = randomUUID();
const ACC_B = randomUUID();
const ACC_OTHER = randomUUID();
const KEY = randomUUID();
const CAP_CAL = randomUUID(); // a key package of a Google PRODUCT
const TOOL_CAL = randomUUID();
const KEY_CAL = randomUUID();
const HOOK_GH = randomUUID();
const HOOK_PLAIN = randomUUID();
const HOOK_OTHER = randomUUID();

const caller = (userId: string) =>
  connectorsRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as unknown as Context);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [MEMBER, OTHER, ADMIN]) {
    await q(`insert into users (id, email) values ($1, $1 || '@x.test')`, [u]);
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1, 'W1', $3, '{}'::jsonb), ($2, 'W2', $4, '{}'::jsonb)`,
    [W1, W2, MEMBER, OTHER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'), (gen_random_uuid(), $3, $4, 'owner')`,
    [W1, MEMBER, W2, OTHER]
  );
  await q(
    `insert into capabilities (id, created_by, name) values
       ($1, $3, 'Google'), ($2, $3, 'Nango - Google Sheets sync'), ($4, $3, 'Google Calendar sync')`,
    [CAP_GOOGLE, CAP_SHEETS, MEMBER, CAP_CAL]
  );
  await q(
    `insert into tools (id, name, created_by, status, metadata) values
       ($1, 'google_sheets', $2, 'active', '{"sync":{"kinds":{"sheet-row":{"arrival":"push"}}}}'::jsonb),
       ($3, 'google_calendar', $2, 'active', '{"sync":{"kinds":{"event":{"arrival":"push"}}}}'::jsonb)`,
    [TOOL_SHEETS, MEMBER, TOOL_CAL]
  );
  await q(
    `insert into links (id, created_by, from_type, from_id, to_type, to_id, link_type) values
       (gen_random_uuid(), $1, 'tool', $2, 'capability', $3, 'member_of'),
       (gen_random_uuid(), $1, 'tool', $4, 'capability', $5, 'member_of')`,
    [MEMBER, TOOL_SHEETS, CAP_SHEETS, TOOL_CAL, CAP_CAL]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, account_hint, workspace_id, created_at) values
       ($1, $4, 'conn', 'api_key', $7, 'ann@x.test', $5, '2026-12-01T00:00:00Z'),
       ($2, $4, 'conn', 'api_key', $7, 'bob@x.test', $5, '2026-12-02T00:00:00Z'),
       ($3, $6, 'conn', 'api_key', $7, 'zed@x.test', null, '2026-12-03T00:00:00Z')`,
    [ACC_A, ACC_B, ACC_OTHER, MEMBER, W1, OTHER, CAP_GOOGLE]
  );
  await q(
    `insert into capabilities (id, created_by, name) values ($1, $2, 'Linear')`,
    [CAP_LINEAR, MEMBER]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, account_hint, created_at) values
       ($1, $2, 'conn', 'api_key', $3, '7f3a9c1e-brk-conn-id', '2026-12-06T00:00:00Z')`,
    [ACC_BROKER, MEMBER, CAP_LINEAR]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, created_at) values
       ($1, $2, 'google · 91624f', 'api_key', $3, '2026-12-04T00:00:00Z')`,
    [KEY, MEMBER, CAP_SHEETS]
  );
  await q(
    `insert into secrets (id, user_id, name, type, capability_id, created_at) values
       ($1, $2, 'google-calendar · 7b7e2d', 'api_key', $3, '2026-12-05T00:00:00Z')`,
    [KEY_CAL, MEMBER, CAP_CAL]
  );
  await q(
    `insert into webhook_subscriptions (id, user_id, workspace_id, name, direction, event_types, secret, active) values
       ($1, $4, $5, 'GitHub changes', 'inbound', '{}', 'sek', true),
       ($2, $4, $5, 'Weekly sync hook', 'inbound', '{}', 'sek', true),
       ($3, $6, $7, 'GitHub events', 'inbound', '{}', 'sek', true),
       ($8, $4, $5, 'Linear regression alerts', 'inbound', '{}', 'sek', true),
       ($9, $4, $5, 'Linear', 'inbound', '{}', 'sek', true)`,
    [
      HOOK_GH,
      HOOK_PLAIN,
      HOOK_OTHER,
      MEMBER,
      W1,
      OTHER,
      W2,
      HOOK_REGRESSION,
      HOOK_LINEAR,
    ]
  );
}, 120_000);

beforeEach(() => {
  h.admins.clear();
  h.enrollment = null;
  vi.mocked(readCodeHostConnections).mockReset();
  vi.mocked(readCodeHostConnections).mockImplementation((async (p: {
    podUserId: string;
  }) => ({
    connected: p.podUserId === MEMBER,
    connections:
      p.podUserId === MEMBER
        ? [
            {
              provider: "github",
              host: "github.com",
              installationId: "inst-acme",
              account: { login: "acme", type: "Organization" },
              verifiedAs: "org_admin",
              connectedAs: "acme",
              verifiedAt: "2026-12-20T10:00:00.000Z",
            },
          ]
        : [],
  })) as never);
});

describe("connectors.sources services: one entry per service", () => {
  it("two accounts of one service, and its key, are ONE entry with three connections", async () => {
    const res = await caller(MEMBER).sources({});
    const google = res.services.filter((s) => s.provider === "google");
    expect(google).toHaveLength(1);
    const g = google[0]!;
    expect(g.key).toBe("google");
    expect(g.kind).toBe("service");
    expect(g.name).toBe("Google");
    const accounts = g.connections.filter((c) => c.kind === "account");
    expect(accounts.map((c) => c.id).sort()).toEqual([ACC_A, ACC_B].sort());
    expect(accounts.map((c) => c.account).sort()).toEqual([
      "ann@x.test",
      "bob@x.test",
    ]);
  });

  it("a Google Calendar key and a Google account are ONE Google entry, each keeping its own mark", async () => {
    const res = await caller(MEMBER).sources({});
    expect(res.services.filter((s) => s.provider === "google")).toHaveLength(1);
    expect(res.services.some((s) => s.provider === "google-calendar")).toBe(
      false
    );
    const g = res.services.find((s) => s.provider === "google")!;
    const cal = g.connections.find((c) => c.id === KEY_CAL)!;
    expect(cal.provider).toBe("google-calendar");
    expect(cal.name).toBe("Google Calendar sync");
    expect(g.connections.find((c) => c.id === ACC_A)!.provider).toBe("google");
    // The plain row keeps its exact mark too.
    expect(res.sources.find((r) => r.id === KEY_CAL)!.provider).toBe(
      "google-calendar"
    );
  });

  it("a key joins its service and is named from its package, never its vault name", async () => {
    const res = await caller(MEMBER).sources({});
    const g = res.services.find((s) => s.provider === "google")!;
    const key = g.connections.find((c) => c.id === KEY)!;
    expect(key.kind).toBe("key");
    expect(key.name).toBe("Google Sheets sync");
    expect(key.name).not.toContain("91624f");
    // The plain rows are unchanged: one row per connection, no new field on them.
    const row = res.sources.find((r) => r.id === KEY)!;
    expect(row.provider).toBe("google");
    expect(row).not.toHaveProperty("accountHint");
    expect(row).not.toHaveProperty("packageName");
    expect(row).not.toHaveProperty("capabilityId");
  });

  it('a hand-made webhook named "GitHub changes" joins GitHub, beside the account', async () => {
    const res = await caller(MEMBER).sources({});
    const gh = res.services.filter((s) => s.provider === "github");
    expect(gh).toHaveLength(1);
    expect(gh[0]!.connections.map((c) => [c.kind, c.id]).sort()).toEqual(
      [
        ["account", "code_host:inst-acme"],
        ["webhook", HOOK_GH],
      ].sort()
    );
    expect(gh[0]!.connections.find((c) => c.kind === "account")!.account).toBe(
      "acme"
    );
    expect(res.sources.find((r) => r.id === HOOK_GH)!.provider).toBe("github");
  });

  it("a mirrored broker account exposes no account label, never the broker's connection id", async () => {
    const res = await caller(MEMBER).sources({});
    const linear = res.services.find((s) => s.provider === "linear")!;
    const acc = linear.connections.find((c) => c.id === ACC_BROKER)!;
    expect(acc.kind).toBe("account");
    expect(acc.account).toBeNull();
    expect(JSON.stringify(res.services)).not.toContain("7f3a9c1e-brk-conn-id");
  });

  it("an admin reading everyone sees whose each row is, and their account labels", async () => {
    h.admins.add(ADMIN);
    const res = await caller(ADMIN).sources({ whose: "everyone" });
    const rows = res.services.flatMap((s) => s.connections);
    const theirs = rows.find((c) => c.id === ACC_A)!;
    expect(theirs.account).toBeTruthy();
    expect(theirs.ownedByCaller).toBe(false);
    expect(theirs.ownerName).toBe(`${MEMBER}@x.test`);
    expect(rows.every((c) => c.ownerName !== undefined)).toBe(true);
    // Never a broker's id, whoever reads.
    expect(rows.find((c) => c.id === ACC_BROKER)!.account).toBeNull();
  });

  it("a member's rows are theirs, named; no other member's label reaches them", async () => {
    const res = await caller(OTHER).sources({});
    const rows = res.services.flatMap((s) => s.connections);
    expect(rows.length).toBeGreaterThan(0);
    for (const c of rows) {
      expect(c.ownedByCaller).toBe(true);
      expect(c.ownerName).toBe(`${OTHER}@x.test`);
    }
  });

  it('a hook joins a service only by its whole name: "Linear" joins, "Linear regression alerts" does not', async () => {
    const res = await caller(MEMBER).sources({});
    const linear = res.services.find((s) => s.provider === "linear")!;
    expect(linear.connections.map((c) => c.id)).toContain(HOOK_LINEAR);
    expect(linear.connections.map((c) => c.id)).not.toContain(HOOK_REGRESSION);
    expect(
      res.services.find((s) => s.key === `address:${HOOK_REGRESSION}`)
    ).toBeDefined();
    // The plain row's provider is exactly as before.
    expect(res.sources.find((r) => r.id === HOOK_REGRESSION)!.provider).toBe(
      "linear"
    );
  });

  it("a webhook naming no service is its own address entry", async () => {
    const res = await caller(MEMBER).sources({});
    const own = res.services.find((s) => s.key === `address:${HOOK_PLAIN}`)!;
    expect(own.kind).toBe("address");
    expect(own.provider).toBe("generic");
    expect(own.name).toBe("Weekly sync hook");
    expect(own.connections.map((c) => c.id)).toEqual([HOOK_PLAIN]);
  });

  it("every connection is a row of `sources`, and nothing is listed twice", async () => {
    const res = await caller(MEMBER).sources({});
    const ids = res.services.flatMap((s) => s.connections.map((c) => c.id));
    expect(ids.sort()).toEqual(res.sources.map((r) => r.id).sort());
  });

  it("a member sees only what they saw before; pod admin sees the rest in the same entries", async () => {
    const mine = await caller(MEMBER).sources({});
    const seen = mine.services.flatMap((s) => s.connections.map((c) => c.id));
    expect(seen).not.toContain(ACC_OTHER);
    expect(seen).not.toContain(HOOK_OTHER);
    expect(
      mine.services.every((s) =>
        s.connections.every((c) => c.ownerUserId === MEMBER)
      )
    ).toBe(true);

    h.admins.add(ADMIN);
    const all = await caller(ADMIN).sources({ whose: "everyone" });
    const g = all.services.find((s) => s.provider === "google")!;
    expect(g.connections.map((c) => c.id)).toContain(ACC_OTHER);
    expect(
      all.services
        .find((s) => s.provider === "github")!
        .connections.map((c) => c.id)
    ).toContain(HOOK_OTHER);
    // Still one entry per service for everyone.
    expect(all.services.filter((s) => s.provider === "google")).toHaveLength(1);
  });

  it("an entry's state is the worst of its connections", async () => {
    await q(`update webhook_subscriptions set active = false where id = $1`, [
      HOOK_GH,
    ]);
    try {
      const res = await caller(MEMBER).sources({});
      const gh = res.services.find((s) => s.provider === "github")!;
      expect(gh.connections.find((c) => c.id === HOOK_GH)!.state).toBe(
        "paused"
      );
      expect(gh.state).toBe("paused");
    } finally {
      await q(`update webhook_subscriptions set active = true where id = $1`, [
        HOOK_GH,
      ]);
    }
  });
});
