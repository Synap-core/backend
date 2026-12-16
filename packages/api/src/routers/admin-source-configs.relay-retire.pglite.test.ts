/**
 * The control plane rotates the pod's relay key by seeding a NEW credential
 * row through the create-only admin source-config door. Through the door's
 * real write (`insertSourceConfigWithSecrets`) on a real Postgres (PGlite):
 *   - a newly seeded relay credential retires the earlier ones (disabled, their
 *     subscriptions moved to it), so the pod holds ONE live credential row;
 *   - the relay's archetype FEEDS (same provider type, other names) and any
 *     other source are untouched;
 *   - the credential reader still answers the newest key.
 * Finding 7151b9ac: six identical "Synap Relay (CP-managed)" rows.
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
import { randomBytes, randomUUID } from "node:crypto";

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

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, db: await h.init() };
});

// `sourceConfigs.list` through its real procedure: a pod admin caller.
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async () => true,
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
import {
  CP_RELAY_SOURCE_NAME,
  readCpRelayCredential,
  resolveVaultReferences,
} from "@synap/database";
import { insertSourceConfigWithSecrets } from "./admin-source-configs.js";
import { sourceConfigsRouter } from "./source-configs.js";
import type { Context } from "../types/context.js";

/** CREATE TABLE from the drizzle definition — columns, types and literal defaults. */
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

type Db = Parameters<typeof insertSourceConfigWithSecrets>[0] & {
  insert: (typeof import("@synap/database"))["db"]["insert"];
  query: (typeof import("@synap/database"))["db"]["query"];
};

/** An unsigned JWT-shaped string — raw, non-JSON plaintext like the CP relay key. */
function relayJwt(issuedDaysAgo = 0): string {
  const enc = (o: object) =>
    Buffer.from(JSON.stringify(o)).toString("base64url");
  const exp = Math.floor(Date.now() / 1000) + (30 - issuedDaysAgo) * 86_400;
  return `${enc({ alg: "ES256" })}.${enc({ type: "pod_relay", podId: "pod-1", exp })}.${randomBytes(16).toString("base64url")}`;
}

let db: Db;

beforeAll(async () => {
  db = (await h.init()) as Db;
  for (const table of [
    schema.secrets,
    schema.sourceConfigs,
    schema.sourceSubscriptions,
  ]) {
    await h.client!.exec(ddlFor(table as unknown as PgTable));
  }
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from source_subscriptions; delete from source_configs; delete from secrets;`
  );
  delete process.env.CP_RELAY_KEY;
  delete process.env.SOURCE_RELAY_KEY;
});

afterAll(async () => {
  await h.client?.close();
});

const userId = randomUUID();

/** The relay credential exactly as the control plane seeds it. */
function seedRelay(relayKey: string) {
  return db.transaction((tx) =>
    insertSourceConfigWithSecrets(tx as unknown as Db, {
      userId,
      providerType: "cp-relay",
      name: CP_RELAY_SOURCE_NAME,
      config: {
        relayUrl: "https://cp.example",
        upstreamType: "__placeholder__",
        upstreamConfig: {},
      },
      secrets: [{ field: "relayKey", value: relayKey }],
    })
  );
}

async function subscribe(sourceConfigId: string): Promise<string> {
  const [row] = await db
    .insert(schema.sourceSubscriptions)
    .values({ userId, feedId: randomUUID(), sourceConfigId })
    .returning();
  return row.id;
}

async function configs() {
  const rows = await db.select().from(schema.sourceConfigs);
  return new Map(rows.map((r) => [r.id, r]));
}

async function subscriptionSource(id: string): Promise<string> {
  const rows = await db.select().from(schema.sourceSubscriptions);
  return rows.find((r) => r.id === id)!.sourceConfigId;
}

describe("a seeded relay credential retires the ones it supersedes", () => {
  it("leaves one live credential row, moves its subscriptions, and spares the feeds", async () => {
    const first = await seedRelay(relayJwt(40));
    const archetype = await db.transaction((tx) =>
      insertSourceConfigWithSecrets(tx as unknown as Db, {
        userId,
        providerType: "cp-relay",
        name: "[Archetype] Feed — leads",
        config: {
          relayUrl: "https://cp.example",
          upstreamType: "web-scraper",
          upstreamConfig: {},
        },
        secrets: [{ field: "relayKey", value: relayJwt(40) }],
      })
    );
    const onFirst = await subscribe(first.row.id);
    const onFeed = await subscribe(archetype.row.id);
    const second = await seedRelay(relayJwt(20));
    const newestKey = relayJwt(0);
    const third = await seedRelay(newestKey);

    expect(second.retiredIds).toEqual([first.row.id]);
    expect(third.retiredIds).toEqual([second.row.id]);

    const rows = await configs();
    const liveCredentials = [...rows.values()].filter(
      (r) => r.name === CP_RELAY_SOURCE_NAME && r.enabled
    );
    expect(liveCredentials.map((r) => r.id)).toEqual([third.row.id]);
    expect(rows.get(first.row.id)?.enabled).toBe(false);
    expect(rows.get(second.row.id)?.enabled).toBe(false);
    // The archetype feed shares the provider type, not the name: a source.
    expect(rows.get(archetype.row.id)?.enabled).toBe(true);

    expect(await subscriptionSource(onFirst)).toBe(third.row.id);
    expect(await subscriptionSource(onFeed)).toBe(archetype.row.id);

    const credential = await readCpRelayCredential({
      database: db,
      resolveVault: resolveVaultReferences,
    });
    expect(credential?.key).toBe(newestKey);
  });

  it("any other source config retires nothing", async () => {
    const relay = await seedRelay(relayJwt(0));
    const rss = await db.transaction((tx) =>
      insertSourceConfigWithSecrets(tx as unknown as Db, {
        userId,
        providerType: "rss-direct",
        name: "Hacker News",
        config: { url: "https://news.ycombinator.com/rss" },
      })
    );

    expect(rss.retiredIds).toEqual([]);
    expect((await configs()).get(relay.row.id)?.enabled).toBe(true);
  });
});

describe("sources list leaves the relay credential out", () => {
  it("lists the relay's feeds and other sources, never its credential", async () => {
    await seedRelay(relayJwt(0));
    const feed = await db.transaction((tx) =>
      insertSourceConfigWithSecrets(tx as unknown as Db, {
        userId,
        providerType: "cp-relay",
        name: "[Archetype] Feed — press",
        config: {
          relayUrl: "https://cp.example",
          upstreamType: "web-scraper",
          upstreamConfig: {},
        },
      })
    );
    const rss = await db.transaction((tx) =>
      insertSourceConfigWithSecrets(tx as unknown as Db, {
        userId,
        providerType: "rss-direct",
        name: "Hacker News",
        config: { url: "https://news.ycombinator.com/rss" },
      })
    );

    const listed = await sourceConfigsRouter
      .createCaller({ authenticated: true, userId } as unknown as Context)
      .list();

    expect(listed.map((r) => r.id).sort()).toEqual(
      [feed.row.id, rss.row.id].sort()
    );
  });
});
