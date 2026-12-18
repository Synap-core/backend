/**
 * GUARD (finding b2c546a4): one person's sync state never reaches another
 * person through a tool row.
 *
 * A provider tool row is shared: one workspace's row serves every member's
 * connection, and `tools.list` / `tools.get` (and every other door that returns
 * a tool row: Hub, MCP, the capability catalog, peer sync) return its metadata
 * whole. Person A's connection syncs here through the REAL store doors (the
 * lease, a run's state write with its error and skipped-item samples, A's
 * intake rules). Then:
 *
 *  1. the tool row itself holds none of it. This is the invariant that covers
 *     EVERY door returning tool rows, present and future: what is not on the
 *     row cannot be returned by one;
 *  2. person B reads the tools through `tools.list` and `tools.get` and sees
 *     the row (with its config), and none of A's state.
 *
 * Seen red with the fix reverted (the store writing on the tool row again):
 * both cases fail on A's markers.
 *
 * NOT covered here: a NEW writer that puts per-connection state on the tool
 * row without going through the store (the store is the one write door,
 * `docs/architecture/sync-sources.md` §2); and WHO may read the row. The
 * visibility floor is stubbed open (B is a member who may see the tool: the
 * leak is in what the row carries, not in who reads it); the floor has its own
 * suites. Also stubbed: the
 * `requires` edges and the capability lookup of `tools.get` (tables not
 * modelled here), and the read-only and audit middlewares.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

// The procedure chain's write-side middlewares (as tools.set-auth-binding.test.ts).
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

vi.mock("../utils/user-visible-where.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { sql } = await import("drizzle-orm");
  return { ...actual, userVisibleWhere: () => sql`true` };
});

vi.mock("../services/links/links-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getLinksFor: vi.fn(async () => []),
}));

vi.mock("../services/tools/tool-capability.js", () => ({
  toolCapabilityForReader: vi.fn(async () => null),
}));

import { tools, secrets } from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import {
  acquireLease,
  patchKindState,
  setKindIntake,
} from "../services/event-sync/sync-state-store.js";
import { toolsRouter } from "./tools.js";

const MIGRATION = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0547_connection_sync_state.sql"
  ),
  "utf8"
);

const PERSON_A = randomUUID();
const PERSON_B = randomUUID();
const TOOL = randomUUID();
const CONN_A = randomUUID();

/** Strings only A's connection carries: none may reach B. */
const MARKERS = [
  CONN_A,
  "A-ERROR-token-revoked-for-a@a.example",
  "A-SKIPPED-thread-id",
  "A-RULE-boss@a.example",
  "intake_rule:a-rule",
];

const CONFIG = {
  sync: {
    enabled: true,
    kinds: { "email.thread": { enabled: true, windowDays: 30 } },
  },
};

const ctxOf = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;

beforeAll(async () => {
  const c = h.client!;
  await c.exec(pgliteTableDdl(tools as never));
  await c.exec(pgliteTableDdl(secrets as never));
  await c.exec(MIGRATION);
  await c.query(
    `insert into tools (id, name, metadata, created_by) values ($1, 'google', $2::jsonb, $3)`,
    [TOOL, JSON.stringify(CONFIG), PERSON_A]
  );
  await c.query(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, account_hint)
     values ($1, $2, 'google', 'api_key', '', '', '', 'nango-a')`,
    [CONN_A, PERSON_A]
  );

  // A's connection syncs, through every write door of the store.
  const key = { toolId: TOOL, kind: "email.thread", connectionId: CONN_A };
  await setKindIntake(key, {
    exclude: [
      {
        key: "a-rule",
        label: "A-RULE-boss@a.example",
        when: [{ path: "from", matches: "A-RULE-boss@a.example" }],
      },
    ],
  } as never);
  await acquireLease(key);
  await patchKindState(key, {
    phase: "failed",
    error: "A-ERROR-token-revoked-for-a@a.example",
    counts: {
      fetched: 3,
      created: 1,
      merged: 0,
      skipped: 1,
      skippedBy: { "intake_rule:a-rule": 1 },
    } as never,
    skipSamples: {
      "intake_rule:a-rule": [
        { externalId: "A-SKIPPED-thread-id", at: new Date().toISOString() },
      ],
    },
  });
});

function leaked(value: unknown): string[] {
  const text = JSON.stringify(value);
  return MARKERS.filter((m) => text.includes(m));
}

describe("one person's sync state never reaches another through a tool row", () => {
  it("the shared tool row holds only the kinds' config", async () => {
    const r = await h.client!.query<{ metadata: unknown }>(
      `select metadata from tools where id = $1`,
      [TOOL]
    );
    // Non-vacuity: the row is there and the scan can see a marker.
    expect(r.rows).toHaveLength(1);
    expect(leaked({ sample: MARKERS[1] })).toEqual([MARKERS[1]]);
    expect(leaked(r.rows[0]!.metadata)).toEqual([]);
    expect(r.rows[0]!.metadata).toEqual(CONFIG);
  });

  it("person B reads the tool through tools.list and tools.get and sees none of A's state", async () => {
    const caller = toolsRouter.createCaller(ctxOf(PERSON_B));

    const list = await caller.list({});
    const row = list.find((t) => t.id === TOOL);
    expect(row, "B must see the shared tool row").toBeDefined();
    expect(
      (row!.metadata as typeof CONFIG).sync.kinds["email.thread"].windowDays
    ).toBe(30);
    expect(leaked(list)).toEqual([]);

    const got = await caller.get({ id: TOOL });
    expect(got.tool.id).toBe(TOOL);
    expect(leaked(got)).toEqual([]);
  });
});
