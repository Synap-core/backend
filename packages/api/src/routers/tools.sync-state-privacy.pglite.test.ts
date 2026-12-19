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
 *     the row (with its config), and none of A's state;
 *  3. a skip sample names the item it skipped (a thread's subject and sender,
 *     task 20dfc718): written by the REAL mapping reader and merge, it is on
 *     A's own record, A's feed (`readConnectionFeed`, behind
 *     `connectors.sourceFeed`) shows it, and B asking A's feed gets
 *     `not_found` and none of it.
 *
 * Seen red with the fix reverted (the store writing on the tool row again):
 * cases 1 and 2 fail on A's markers. Case 3 is non-vacuous only while samples
 * keep the subject: it asserts A's record and A's feed carry it.
 *
 * NOT covered here: a NEW writer that puts per-connection state on the tool
 * row without going through the store (the store is the one write door,
 * `docs/architecture/sync-sources.md` §2); and WHO may read the row. The
 * visibility floor is stubbed open (B is a member who may see the tool: the
 * leak is in what the row carries, not in who reads it); the floor has its own
 * suites. Also stubbed: the
 * `requires` edges and the capability lookup of `tools.get` (tables not
 * modelled here), the read-only and audit middlewares, and the capability →
 * sync tool join of the feed door (`resolveRowSyncProvider`: A's connection
 * runs on this tool row).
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

vi.mock(
  "../services/capabilities/capability-nango-sync.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    resolveRowSyncProvider: vi.fn(async () => {
      const c = h.client!;
      const r = await c.query<{ id: string; metadata: unknown }>(
        `select id, metadata from tools where id = $1`,
        [TOOL]
      );
      return { provider: "google", tool: r.rows[0] };
    }),
  })
);

import {
  tools,
  secrets,
  events,
  proposals,
  entities,
  channels,
  entityExternalLinks,
} from "@synap/database/schema";
import { pgliteSchemaDdl, pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import {
  acquireLease,
  patchKindState,
  setKindIntake,
} from "../services/event-sync/sync-state-store.js";
import { mapDeclaredItems } from "../services/event-sync/declared-sync-kind.js";
import { syncKindMappingSchema } from "../services/event-sync/sync-mapping.js";
import { GOOGLE_THREAD_MAPPING } from "../services/event-sync/google-sync-mappings.js";
import { mergeSkipSamples } from "../services/event-sync/skip-samples.js";
import { readConnectionFeed } from "../services/capabilities/connection-intake.js";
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

/** What A's skipped thread is named by, for A only. */
const A_SUBJECT = "A-SUBJECT-salary review";
const A_SENDER = "A-SENDER Boss";

/** Strings only A's connection carries: none may reach B. */
const MARKERS = [
  CONN_A,
  "A-ERROR-token-revoked-for-a@a.example",
  "A-SKIPPED-thread-id",
  "A-RULE-boss@a.example",
  "intake_rule:a-rule",
  A_SUBJECT,
  A_SENDER,
];

/** The thread A's rule skips, as the provider list read returns it. */
const A_THREAD = {
  id: "A-SKIPPED-thread-id",
  messages: [
    {
      id: "A-m-1",
      labelIds: ["INBOX"],
      headers: [
        { name: "From", value: `"${A_SENDER}" <A-RULE-boss@a.example>` },
        { name: "Subject", value: A_SUBJECT },
      ],
    },
  ],
};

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
  await c.exec(
    pgliteSchemaDdl([
      events,
      proposals,
      entities,
      channels,
      entityExternalLinks,
    ] as never)
  );
  await c.exec(MIGRATION);
  await c.query(
    `insert into tools (id, name, metadata, created_by) values ($1, 'google', $2::jsonb, $3)`,
    [TOOL, JSON.stringify(CONFIG), PERSON_A]
  );
  await c.query(
    `insert into secrets (id, user_id, name, type, encrypted_data, iv, auth_tag, account_hint, capability_id)
     values ($1, $2, 'google', 'api_key', '', '', '', 'nango-a', $3)`,
    [CONN_A, PERSON_A, randomUUID()]
  );

  // A's connection syncs, through every write door of the store.
  const key = { toolId: TOOL, kind: "email.thread", connectionId: CONN_A };
  const rule = {
    key: "a-rule",
    label: "A-RULE-boss@a.example",
    when: [
      {
        any: "messages",
        path: "headers[name=From].value",
        matches: "*A-RULE-boss@a.example*",
      },
    ],
  };
  await setKindIntake(key, { exclude: [rule] } as never);
  // The skipped thread's sample, as a run keeps it: the REAL mapping reader
  // names the item, the REAL merge keeps it.
  const mapped = mapDeclaredItems(
    syncKindMappingSchema.parse(GOOGLE_THREAD_MAPPING),
    [A_THREAD],
    "google",
    [rule as never]
  );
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
    skipSamples: mergeSkipSamples(
      undefined,
      mapped.skippedItems ?? [],
      new Date().toISOString()
    ),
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

describe("a skip sample names its item for its owner only", () => {
  it("A's own record keeps the skipped thread's subject and sender", async () => {
    const r = await h.client!.query<{ state: unknown }>(
      `select state from connection_sync_state where connection_id = $1`,
      [CONN_A]
    );
    expect(r.rows).toHaveLength(1);
    expect((r.rows[0]!.state as { skipSamples?: unknown }).skipSamples).toEqual(
      {
        "intake_rule:a-rule": [
          {
            externalId: "A-SKIPPED-thread-id",
            at: expect.any(String),
            title: A_SUBJECT,
            from: A_SENDER,
          },
        ],
      }
    );
  });

  it("A's feed names the skipped row by its subject and sender", async () => {
    const page = await readConnectionFeed({
      userId: PERSON_A,
      connectionId: CONN_A,
      outcome: "skipped",
      visible: {},
    });
    expect(page.ok).toBe(true);
    if (!page.ok) return;
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]).toMatchObject({
      outcome: "skipped",
      kind: "email.thread",
      reason: "intake_rule:a-rule",
      item: {
        provider: "google",
        externalId: "A-SKIPPED-thread-id",
        title: A_SUBJECT,
        from: A_SENDER,
      },
    });
  });

  it("B asking A's feed gets not_found and none of A's samples", async () => {
    const page = await readConnectionFeed({
      userId: PERSON_B,
      connectionId: CONN_A,
      visible: {},
    });
    expect(page).toMatchObject({ ok: false, reason: "not_found" });
    expect(leaked(page)).toEqual([]);
  });
});
