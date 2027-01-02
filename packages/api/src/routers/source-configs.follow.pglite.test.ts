/**
 * `sourceConfigs.createAndFollow` (Add a source, from scratch: a feed, a JSON
 * API), through the real procedure on real Postgres (PGlite): a source that
 * passes its test call is followed (one `source_subscription`, in the chosen
 * space, owned by the caller) and its first fetch is queued; one that fails
 * its test, or cannot be followed, leaves nothing behind (config, key,
 * subscription); a refused queue keeps the subscription and says so.
 * `sourceSubscriptions.create` goes through the same subscription door, and an
 * update never touches what the feed workers keep in `params`. Both follow into
 * a space only for a person who may write in it.
 *
 * Stubbed: the pod-admin probe, `fetch` (the feed), the queue (`getBoss`).
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeAll,
  afterAll,
  afterEach,
} from "vitest";
import { randomUUID } from "node:crypto";

const guardedFeed = vi.hoisted(() => ({
  fetch: vi.fn(async (..._args: unknown[]): Promise<Response> => {
    throw new Error("no feed set for this test");
  }),
}));

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
  process.env.VAULT_SERVER_KEY = "cd".repeat(32);
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: (sql: string, params?: unknown[]) => Promise<{ rows: any[] }>;
      close: () => Promise<void>;
    },
    db: null as unknown,
    admins: new Set<string>(),
    sent: [] as Array<{ queue: string; data: Record<string, unknown> }>,
    queueDown: false,
    followDown: false,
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
  return { ...actual, db: await h.init(), getDb: async () => h.init() };
});
// The feed is read through the pod's guarded fetch (outside addresses only),
// which this suite stands in for: no network, no local server.
vi.mock("@synap/shared-utils", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  safePublicFetch: (...args: unknown[]) => guardedFeed.fetch(...args),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({
    send: async (queue: string, data: Record<string, unknown>) => {
      if (h.queueDown) throw new Error("queue down");
      h.sent.push({ queue, data });
      return "job";
    },
  }),
}));
vi.mock("../services/sources/follow-source.js", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../services/sources/follow-source.js")
    >();
  return {
    ...actual,
    followSource: (...args: Parameters<typeof actual.followSource>) => {
      if (h.followDown) throw new Error("follow down");
      return actual.followSource(...args);
    },
  };
});
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));
vi.mock("../middleware/read-only-guard.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { readOnlyGuardMiddleware: t.middleware(({ next }) => next()) };
});
vi.mock("../middleware/audit-log.js", async () => {
  const { t } = await import("../init-trpc.js");
  return { auditLogMiddleware: t.middleware(({ next }) => next()) };
});

import { sourceConfigsRouter } from "./source-configs.js";
import { sourceSubscriptionsRouter } from "./source-subscriptions.js";
import { feedsRouter } from "./feeds.js";
import type { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../types/context.js";

const q = (text: string, params?: unknown[]) => h.client!.query(text, params);

const ADMIN = randomUUID();
const MEMBER = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();

const ctxOf = (userId: string) =>
  ({ authenticated: true, userId }) as unknown as Context;
const caller = (userId: string) =>
  sourceConfigsRouter.createCaller(ctxOf(userId));

const feedInput = (name: string) => ({
  providerType: "rss-direct",
  name,
  config: { url: `https://${name}.example.test/feed.xml` },
  workspaceId: SPACE,
});

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>t</title>
<item><title>One</title><link>https://x.test/1</link><guid>1</guid></item></channel></rss>`;
const feedAnswers = (status = 200, body = RSS) =>
  guardedFeed.fetch.mockImplementation(
    async () => new Response(body, { status })
  );

const count = async (table: string) =>
  (await q(`select count(*)::int as n from ${table}`)).rows[0].n as number;

beforeAll(async () => {
  await h.init();
  for (const table of [
    schema.secrets,
    schema.sourceConfigs,
    schema.sourceSubscriptions,
    schema.users,
    schema.apiKeys,
    schema.workspaces,
    schema.workspaceMembers,
  ]) {
    await h.client!.exec(pgliteTableDdl(table as unknown as PgTable));
  }
  for (const id of [ADMIN, MEMBER]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $1 || '@x.test', 'human')`,
      [id]
    );
  }
  // SPACE is the admin's, where the member may only read; OTHER_SPACE is the
  // member's, where the admin holds no seat.
  await q(
    `insert into workspaces (id, name, owner_id, settings) values
       ($1, 'Space', $2, '{}'::jsonb), ($3, 'Other', $4, '{}'::jsonb)`,
    [SPACE, ADMIN, OTHER_SPACE, MEMBER]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(), $1, $2, 'owner'),
       (gen_random_uuid(), $1, $4, 'viewer'),
       (gen_random_uuid(), $3, $4, 'owner')`,
    [SPACE, ADMIN, OTHER_SPACE, MEMBER]
  );
  h.admins.add(ADMIN);
}, 120_000);

afterAll(async () => {
  await h.client?.close();
});

afterEach(async () => {
  guardedFeed.fetch.mockReset();
  h.sent.length = 0;
  h.queueDown = false;
  h.followDown = false;
  await q(`delete from source_subscriptions`);
  await q(`delete from source_configs`);
  await q(`delete from secrets`);
});

describe("sourceConfigs.createAndFollow", () => {
  it("follows a source that passes its test: one subscription, the chosen space, owned by the caller, first fetch queued", async () => {
    feedAnswers();
    const out = await caller(ADMIN).createAndFollow(feedInput("good"));

    expect(out).toMatchObject({ status: "followed", sync: "queued" });
    if (out.status !== "followed") throw new Error("not followed");

    const subs = await q(`select * from source_subscriptions`);
    expect(subs.rows).toHaveLength(1);
    expect(subs.rows[0]).toMatchObject({
      id: out.subscriptionId,
      source_config_id: out.sourceConfigId,
      user_id: ADMIN,
      workspace_id: SPACE,
      status: "active",
      last_fetched_at: null,
    });
    const cfg = await q(
      `select workspace_id, last_test_status from source_configs where id = $1`,
      [out.sourceConfigId]
    );
    expect(cfg.rows[0]).toMatchObject({
      workspace_id: SPACE,
      last_test_status: "ok",
    });
    // The same job a scheduled fetch runs, for this subscription.
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toMatchObject({
      queue: "feed-source-execute",
      data: { subscriptionId: out.subscriptionId },
    });
  });

  it("an unreachable source is removed whole: no config, no key, no subscription, no fetch", async () => {
    feedAnswers(500, "boom");
    const out = await caller(ADMIN).createAndFollow({
      providerType: "http-api",
      name: "bad-api",
      config: { endpoint: "https://api.example.test/x" },
      workspaceId: SPACE,
      secrets: [{ field: "headers.Authorization", value: "Bearer sk-secret" }],
    });

    expect(out.status).toBe("unreachable");
    expect(await count("source_configs")).toBe(0);
    expect(await count("secrets")).toBe(0);
    expect(await count("source_subscriptions")).toBe(0);
    expect(h.sent).toHaveLength(0);
  });

  it("a subscription that cannot be made removes the source and says why", async () => {
    feedAnswers();
    h.followDown = true;
    await expect(
      caller(ADMIN).createAndFollow(feedInput("half"))
    ).rejects.toThrow("follow down");
    expect(await count("source_configs")).toBe(0);
    expect(await count("source_subscriptions")).toBe(0);
  });

  it("a refused queue keeps the followed source and reports the sync as not started", async () => {
    feedAnswers();
    h.queueDown = true;
    const out = await caller(ADMIN).createAndFollow(feedInput("noqueue"));
    expect(out).toMatchObject({ status: "followed", sync: "not_started" });
    expect(await count("source_subscriptions")).toBe(1);
  });

  it("a member is refused and nothing is stored", async () => {
    feedAnswers();
    await expect(
      caller(MEMBER).createAndFollow(feedInput("nope"))
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await count("source_configs")).toBe(0);
  });
});

describe("sourceSubscriptions.create shares the one subscription door", () => {
  const subs = (userId: string) =>
    sourceSubscriptionsRouter.createCaller(ctxOf(userId));

  it("subscribes an enabled source and refuses a disabled one", async () => {
    feedAnswers();
    const cfg = await caller(ADMIN).create({
      providerType: "rss-direct",
      name: "plain",
      config: { url: "https://plain.example.test/feed.xml" },
    });
    const row = await subs(ADMIN).create({
      feedId: randomUUID(),
      sourceConfigId: cfg.id,
    });
    expect(row).toMatchObject({ userId: ADMIN, sourceConfigId: cfg.id });

    await caller(ADMIN).update({ id: cfg.id, patch: { enabled: false } });
    await expect(
      subs(ADMIN).create({ feedId: randomUUID(), sourceConfigId: cfg.id })
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

/**
 * NEGATIVE CONTROL: set `params` to the caller's object in `update` and the
 * first two cases fail; drop `callerParams` and the forged keys land.
 */
describe("a caller's params never touch the feed workers' own keys", () => {
  const subs = sourceSubscriptionsRouter.createCaller(ctxOf(ADMIN));
  const progress = {
    seenUrls: ["https://a.test/1"],
    pendingHighlights: [{ title: "One", url: "https://a.test/1", topics: [] }],
    failedAttempts: { "https://a.test/2": 2 },
    givenUpItems: [{ title: "Three", url: "https://a.test/3", reason: "x" }],
    fetchFailures: { count: 3, at: "2026-12-01T05:00:00Z" },
  };
  const forged = { seenUrls: [], fetchFailures: null, givenUpItems: [] };

  async function subscribed(status: string) {
    const cfg = await caller(ADMIN).create({
      providerType: "rss-direct",
      name: "kept",
      config: { url: "https://kept.example.test/feed.xml" },
    });
    const row = await subs.create({
      feedId: randomUUID(),
      sourceConfigId: cfg.id,
      params: {
        targetProfileSlug: "old",
        scheduleCron: "0 6 * * *",
        ...forged,
      },
    });
    expect(row.params).toEqual({
      targetProfileSlug: "old",
      scheduleCron: "0 6 * * *",
    });
    await q(
      `update source_subscriptions set params = params || $2::jsonb, status = $3, error_message = 'why' where id = $1`,
      [row.id, JSON.stringify(progress), status]
    );
    return row.id;
  }

  it("an update merges the caller's keys and keeps the rest", async () => {
    const id = await subscribed("active");
    const row = await subs.update({
      id,
      patch: { params: { targetProfileSlug: "new", ...forged } },
    });
    expect(row).toMatchObject({ status: "active", errorMessage: "why" });
    expect(row!.params).toEqual({
      targetProfileSlug: "new",
      scheduleCron: "0 6 * * *",
      ...progress,
    });
  });

  it("switching a stopped source on starts its count afresh, and keeps what it handled", async () => {
    const { fetchFailures: _f, givenUpItems: _g, ...handled } = progress;
    const expected = {
      targetProfileSlug: "old",
      scheduleCron: "0 6 * * *",
      ...handled,
    };

    const resumed = await subs.resume({ id: await subscribed("error") });
    expect(resumed).toMatchObject({ status: "active", errorMessage: null });
    expect(resumed!.params).toEqual(expected);

    const updated = await subs.update({
      id: await subscribed("error"),
      patch: { status: "active", params: { targetProfileSlug: "new" } },
    });
    expect(updated).toMatchObject({ status: "active", errorMessage: null });
    expect(updated!.params).toEqual({ ...expected, targetProfileSlug: "new" });
  });
});

describe("a source is sent as its owner set it", () => {
  const subs = (userId: string) =>
    sourceSubscriptionsRouter.createCaller(ctxOf(userId));
  const search = (
    config: Record<string, unknown>,
    upstreamType = "rsshub"
  ) => ({
    derivedQueries: [{ upstreamType, config, label: "Search" }],
  });

  const RELAY = "Synap Relay (CP-managed)";
  /** The admin's source; the relay is the pod's under the name it comes with. */
  const source = async (providerType: "http-api" | "cp-relay", name = RELAY) =>
    (
      await caller(ADMIN).create({
        providerType,
        name,
        config:
          providerType === "http-api"
            ? { endpoint: "https://api.example.test/x" }
            : {
                relayUrl: "https://relay.example.test",
                relayKey: "k",
                upstreamType: "serpapi",
                upstreamConfig: { query: "x" },
              },
      })
    ).id;

  it.each([
    ["endpoint", "http-api", ADMIN, { endpoint: "https://b.example.test" }],
    ["headers", "http-api", ADMIN, { headers: { "X-Api": "vault://x" } }],
    ["relayUrl", "cp-relay", MEMBER, { relayUrl: "https://b.example.test" }],
    [
      "derivedQueries.rsshub.rsshubBase",
      "cp-relay",
      MEMBER,
      search({ route: "/x", rsshubBase: "https://b.example.test" }),
    ],
  ] as const)(
    "a subscription cannot set %s, when following or later",
    async (name, providerType, follower, params) => {
      const sourceConfigId = await source(providerType);
      const refused = {
        code: "BAD_REQUEST",
        message: expect.stringContaining(name),
      };
      await expect(
        subs(follower).create({ feedId: randomUUID(), sourceConfigId, params })
      ).rejects.toMatchObject(refused);
      expect(await count("source_subscriptions")).toBe(0);

      const row = await subs(follower).create({
        feedId: randomUUID(),
        sourceConfigId,
        params: { scheduleCron: "0 6 * * *" },
      });
      await expect(
        subs(follower).update({ id: row.id, patch: { params } })
      ).rejects.toMatchObject(refused);
      const [kept] = (await q(`select params from source_subscriptions`)).rows;
      expect(kept.params).toEqual({ scheduleCron: "0 6 * * *" });
    }
  );

  it("a member's search is kept", async () => {
    const params = search({ query: "seed funding" }, "google-news-rss");
    const row = await subs(MEMBER).create({
      feedId: randomUUID(),
      sourceConfigId: await source("cp-relay"),
      params,
    });
    expect(row.params).toEqual(params);
  });

  it("the owner's own planned searches are kept as written", async () => {
    const params = search({ url: "https://page.example.test" }, "web-scraper");
    const row = await subs(ADMIN).create({
      feedId: randomUUID(),
      sourceConfigId: await source("cp-relay"),
      params,
    });
    expect(row.params).toEqual(params);
  });
});

describe("a source kept in no space is its owner's alone", () => {
  const RELAY = "Synap Relay (CP-managed)";
  const privateSource = async (providerType: string, name: string) =>
    (
      await caller(ADMIN).create({
        providerType,
        name,
        config:
          providerType === "cp-relay"
            ? {
                relayUrl: "https://relay.example.test",
                relayKey: "k",
                upstreamType: "serpapi",
                upstreamConfig: {},
              }
            : { url: "https://own.example.test/feed.xml" },
      })
    ).id;
  const follow = (userId: string, sourceConfigId: string) =>
    sourceSubscriptionsRouter
      .createCaller(ctxOf(userId))
      .create({ feedId: randomUUID(), sourceConfigId });

  it("a member cannot follow the admin's; the admin can, and everybody the relay", async () => {
    const own = await privateSource("rss-direct", "Admin's feed");
    const ownRelayFeed = await privateSource("cp-relay", "[Archetype] Feed");
    const relay = await privateSource("cp-relay", RELAY);
    // Named like the relay, but no relay.
    const named = await privateSource("rss-direct", RELAY);

    for (const id of [own, ownRelayFeed, named]) {
      await expect(follow(MEMBER, id)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(follow(ADMIN, id)).resolves.toMatchObject({ userId: ADMIN });
    }
    await expect(follow(MEMBER, relay)).resolves.toMatchObject({
      userId: MEMBER,
    });
  });

  it("a member who followed the admin's keeps the row, and no longer reads its name", async () => {
    const own = await privateSource("rss-direct", "Admin's feed");
    const id = randomUUID();
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id, params, status) values ($1, $2, $3, $4, '{}'::jsonb, 'active')`,
      [id, MEMBER, randomUUID(), own]
    );
    const mine = await follow(ADMIN, own);
    const reads = async (userId: string, subscriptionId: string) => [
      (
        await sourceSubscriptionsRouter
          .createCaller(ctxOf(userId))
          .get({ id: subscriptionId })
      ).sourceConfig.name,
      (await feedsRouter.createCaller(ctxOf(userId)).list({}))[0]!.sourceConfig
        .name,
      (await feedsRouter.createCaller(ctxOf(userId)).countBySourceConfig())[0]!
        .sourceConfigName,
    ];
    expect(await reads(MEMBER, id)).toEqual([
      "This source is kept by its owner. Ask them if you need what it brings.",
      "This source is kept by its owner. Ask them if you need what it brings.",
      null,
    ]);
    expect(await reads(ADMIN, mine.id)).toEqual([
      "Admin's feed",
      "Admin's feed",
      "Admin's feed",
    ]);
  });
});

/**
 * NEGATIVE CONTROL: drop the `assertWorkspaceWrite` of `followSource` and every
 * refusal here resolves.
 */
describe("a source is followed into a space its follower may write in", () => {
  const RELAY = "Synap Relay (CP-managed)";
  const relay = async () =>
    (
      await caller(ADMIN).create({
        providerType: "cp-relay",
        name: RELAY,
        config: {
          relayUrl: "https://relay.example.test",
          relayKey: "k",
          upstreamType: "serpapi",
          upstreamConfig: {},
        },
      })
    ).id;
  const follow = (
    userId: string,
    sourceConfigId: string,
    workspaceId?: string | null
  ) =>
    sourceSubscriptionsRouter
      .createCaller(ctxOf(userId))
      .create({ feedId: randomUUID(), sourceConfigId, workspaceId });

  it("sourceSubscriptions.create: no seat or a viewer's is refused, a writing seat and no space are not", async () => {
    const id = await relay();
    for (const [userId, space] of [
      [ADMIN, OTHER_SPACE],
      [MEMBER, SPACE],
      [MEMBER, randomUUID()],
    ] as const) {
      await expect(follow(userId, id, space)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    expect(await count("source_subscriptions")).toBe(0);

    await expect(follow(MEMBER, id, OTHER_SPACE)).resolves.toMatchObject({
      workspaceId: OTHER_SPACE,
    });
    await expect(follow(MEMBER, id)).resolves.toMatchObject({
      workspaceId: null,
    });
  });

  it("sourceConfigs.createAndFollow: refused, and nothing is kept", async () => {
    feedAnswers();
    await expect(
      caller(ADMIN).createAndFollow({
        ...feedInput("elsewhere"),
        workspaceId: OTHER_SPACE,
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await count("source_configs")).toBe(0);
    expect(await count("source_subscriptions")).toBe(0);
    expect(h.sent).toHaveLength(0);
  });
});
