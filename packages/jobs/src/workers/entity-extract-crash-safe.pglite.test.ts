/**
 * A feed item is never lost and never doubled when its job dies halfway.
 *
 * The main case kills the job at EACH of its transactions in turn (that one
 * and every later one fail, as when the process is gone), redelivers it, and
 * expects one entity per item, each item in exactly one digest, and one
 * `feed.entity_extract` fact that counts what both tries did.
 *
 * Real: the worker, the create door, the row lock and the seen list, on
 * PGlite. Stubbed: the classifier's HTTP answer, the event log, the fan-out,
 * and the feed channel's lookup.
 *
 * DOES NOT SEE: two deliveries truly at once (PGlite is one connection).
 *
 * NEGATIVE CONTROL: mark the URLs before the loop (in the "dropped"
 * transaction) and "killed at" and "one bad item" fail; end the worker's
 * outer catch with `return result` and every `rejects` fails; call
 * `item.publishedAt.toISOString()` and every case fails; let an unscored item
 * into `dropped` and "a feed with a relevance threshold" fails; pass
 * `finished: true` for every try and every case that reads `runFacts` fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  /** Transactions the process lives through. */
  transactionsLeft: Infinity,
  refusedUrl: null as string | null,
  classifierDown: false,
  createTries: [] as string[],
  channelId: "11111111-1111-4111-8111-111111111111",
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const real = drizzle(client, { schema: schema as never });
  const db = new Proxy(real, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (key === "transaction") {
        return async (...args: Parameters<typeof target.transaction>) => {
          if (h.transactionsLeft <= 0) throw new Error("process killed");
          h.transactionsLeft -= 1;
          return target.transaction(...args);
        };
      }
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    EventRepository: class {
      append = async () => undefined;
    },
    ChannelRepository: class {
      ensureProactiveFeedChannel = async () => ({ id: h.channelId });
    },
    materializeEntity: async (
      ...args: Parameters<typeof actual.materializeEntity>
    ) => {
      const url = String(args[0].properties?.url);
      h.createTries.push(url);
      if (url === h.refusedUrl)
        throw new Error("this one can never be written");
      return actual.materializeEntity(...args);
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  dispatchOwed: async () => 0,
}));
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => ({
    endpoint: "https://is.test",
    apiKey: "key",
  }),
}));

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import {
  handleEntityExtract,
  type EntityExtractJobPayload,
} from "./entity-extract-worker.js";

const OWNER = randomUUID();
const SOURCE = randomUUID();
const SUBSCRIPTION = randomUUID();
const FEED = randomUUID();
const URLS = ["https://a.test/1", "https://a.test/2", "https://a.test/3"];
const PUBLISHED = "2026-12-01T08:00:00.000Z";

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

/** One job, as the queue hands it over: its payload has been through JSON. */
const job = (urls = URLS): { data: EntityExtractJobPayload } =>
  JSON.parse(
    JSON.stringify({
      data: {
        subscriptionId: SUBSCRIPTION,
        feedId: FEED,
        userId: OWNER,
        runId: randomUUID(),
        items: urls.map((url) => ({
          externalId: url,
          url,
          title: `Item ${url}`,
          publishedAt: new Date(PUBLISHED),
        })),
      },
    })
  );

const entityUrls = async () =>
  (
    await q<{ url: string }>(
      `select properties->>'url' as url from entities order by 1`
    )
  ).map((r) => r.url);

/** Every item link in every digest posted, in order. */
const digestUrls = async () =>
  (await q<{ content: string }>(`select content from messages`))
    .flatMap((m) => [...m.content.matchAll(/\]\((.*?)\)/g)].map((l) => l[1]))
    .sort();

const params = async () =>
  (
    await q<{ params: Record<string, unknown> }>(
      `select params from source_subscriptions`
    )
  )[0]!.params;

/** What each `feed.entity_extract` owed says, oldest first. */
const runFacts = async () =>
  (
    await q<{ data: Record<string, unknown> }>(
      `select payload->'data' as data from event_outbox
        where type = 'feed.entity_extract.completed' order by created_at`
    )
  ).map((r) => r.data);

async function reset() {
  h.transactionsLeft = Infinity;
  h.refusedUrl = null;
  h.classifierDown = false;
  h.createTries = [];
  await h.client!.exec(
    `delete from entities; delete from entity_identity_signals;
     delete from messages; delete from event_outbox;
     delete from source_subscriptions;`
  );
  await q(
    `insert into source_subscriptions (id, user_id, feed_id, source_config_id, params)
     values ($1, $2, $3, $4, '{"query":"kept"}'::jsonb)`,
    [SUBSCRIPTION, OWNER, FEED, SOURCE]
  );
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(pgliteTableDdl(value));
  }
  await h.client!.exec(
    `create unique index event_outbox_dedupe on event_outbox (dedupe_key) where dedupe_key is not null`
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, is_active, scope, entity_scope)
     values ($1, 'bookmark', 'Bookmark', 'kind', true, 'system', 'pod')`,
    [randomUUID()]
  );
  await q(
    `insert into source_configs (id, user_id, provider_type, name, config)
     values ($1, $2, 'http-api', 'News', '{}'::jsonb)`,
    [SOURCE, OWNER]
  );
  vi.stubGlobal("fetch", async (_url: string, init: { body: string }) => {
    if (h.classifierDown) return new Response("down", { status: 503 });
    const { items } = JSON.parse(init.body) as {
      items: Array<{ id: string; title: string; url: string }>;
    };
    return Response.json({
      items: items.map((i) => ({
        ...i,
        topics: [],
        relevanceScore: 0.9,
        summary: "A summary",
      })),
    });
  });
}, 120_000);

beforeEach(reset);

describe("a feed job that dies halfway", () => {
  it("killed at any of its transactions, then redelivered: each item once", async () => {
    let kills = 0;
    for (let survives = 0; ; survives++) {
      await reset();
      const delivery = job();
      h.transactionsLeft = survives;
      const died = await handleEntityExtract(delivery).then(
        () => false,
        () => true
      );
      if (!died) break;
      kills++;

      h.transactionsLeft = Infinity;
      await handleEntityExtract(delivery);
      const at = `killed at transaction ${survives + 1}`;
      expect(await entityUrls(), at).toEqual(URLS);
      expect(await digestUrls(), at).toEqual(URLS);
      expect(await params(), at).toMatchObject({
        query: "kept",
        pendingHighlights: [],
        openReads: [],
      });
      expect(await runFacts(), at).toMatchObject([
        { itemsReceived: 3, itemsDeduped: 0, itemsCreated: 3 },
      ]);
    }
    // One per item, the digest and the record: the loop did visit the gaps.
    expect(kills).toBeGreaterThanOrEqual(URLS.length + 2);
  });

  it("a finished job delivered again adds nothing", async () => {
    const delivery = job();
    await handleEntityExtract(delivery);
    expect(await handleEntityExtract(delivery)).toMatchObject({
      ok: true,
      itemsDeduped: 3,
      itemsCreated: 0,
    });
    expect(await entityUrls()).toEqual(URLS);
    expect(await digestUrls()).toEqual(URLS);
  });

  it("keeps the item's date, which the queue turned into text", async () => {
    await handleEntityExtract(job());
    const [row] = await q<{ at: string }>(
      `select properties->>'publishedAt' as at from entities limit 1`
    );
    expect(row!.at).toBe(PUBLISHED);
  });
});

describe("one bad item", () => {
  it("stops no other, is retried, then given up on", async () => {
    h.refusedUrl = URLS[1]!;
    const delivery = job();
    const others = [URLS[0], URLS[2]];

    await expect(handleEntityExtract(delivery)).rejects.toThrow(
      /did not finish/
    );
    expect(await entityUrls()).toEqual(others);
    expect(await digestUrls()).toEqual(others);

    // pg-boss's three retries: the last one lets it go.
    await expect(handleEntityExtract(delivery)).rejects.toThrow();
    await expect(handleEntityExtract(delivery)).rejects.toThrow();
    await handleEntityExtract(delivery);
    const tries = h.createTries.filter((u) => u === URLS[1]).length;
    expect(tries).toBe(4);

    // The next fetch lists it again: not tried again.
    await handleEntityExtract(job());
    expect(h.createTries.filter((u) => u === URLS[1])).toHaveLength(tries);
    expect(await entityUrls()).toEqual(others);
    expect(await digestUrls()).toEqual(others);
  });

  it("is created once by the retry when it can be written after all", async () => {
    h.refusedUrl = URLS[1]!;
    const delivery = job();
    await expect(handleEntityExtract(delivery)).rejects.toThrow();
    h.refusedUrl = null;
    await handleEntityExtract(delivery);
    expect(await entityUrls()).toEqual(URLS);
    expect(await digestUrls()).toEqual(URLS);
    expect((await params()).failedAttempts).toEqual({});
  });

  it("the run is told once it is over, by the try that ends it, with all its tries did", async () => {
    h.refusedUrl = URLS[1]!;
    const delivery = job();
    await expect(handleEntityExtract(delivery)).rejects.toThrow();
    expect(await runFacts()).toEqual([]);
    // Another run of the same source, before the retry.
    await handleEntityExtract(job(["https://a.test/4"]));
    expect(await runFacts()).toMatchObject([{ itemsCreated: 1 }]);

    h.refusedUrl = null;
    await handleEntityExtract(delivery);
    expect((await runFacts())[1]).toMatchObject({
      itemsReceived: 3,
      itemsDeduped: 0,
      itemsClassified: 3,
      itemsCreated: 3,
    });
    await handleEntityExtract(delivery);
    expect(await runFacts()).toHaveLength(2);
  });

  /** RED when `lastTry` is always false: nothing is ever said of the run. */
  it("a last try that still fails says what the run did", async () => {
    h.refusedUrl = URLS[1]!;
    await expect(
      handleEntityExtract({ ...job(), retryCount: 3, retryLimit: 3 })
    ).rejects.toThrow(/did not finish/);
    expect(await runFacts()).toMatchObject([{ itemsCreated: 2 }]);
  });
});

describe("a feed with a relevance threshold, its classifier down", () => {
  const withThreshold = () =>
    q(
      `update source_subscriptions set params = '{"agentConfig":{"minRelevanceScore":0.5}}'::jsonb`
    );
  const errorMessage = async () =>
    (
      await q<{ error_message: string | null }>(
        `select error_message from source_subscriptions`
      )
    )[0]!.error_message;

  it("drops nothing: the items are scored and saved by a later try", async () => {
    await withThreshold();
    h.classifierDown = true;
    const delivery = job();
    await expect(handleEntityExtract(delivery)).rejects.toThrow();
    expect(await entityUrls()).toEqual([]);
    expect((await params()).seenUrls).toEqual([]);

    h.classifierDown = false;
    await handleEntityExtract(delivery);
    expect(await entityUrls()).toEqual(URLS);
    expect(await digestUrls()).toEqual(URLS);
    expect(await errorMessage()).toBeNull();
  }, 60_000);

  it("after four tries the subscription names what it gave up on, and why", async () => {
    await withThreshold();
    h.classifierDown = true;
    const delivery = job();
    for (let i = 0; i < 3; i++) {
      await expect(handleEntityExtract(delivery)).rejects.toThrow();
      expect(await errorMessage()).toBeNull();
    }
    expect(await handleEntityExtract(delivery)).toMatchObject({ ok: true });
    expect(await entityUrls()).toEqual([]);
    expect(await errorMessage()).toMatch(
      /https:\/\/a\.test\/3.*could not be scored.*2 more/
    );
    const { givenUpItems } = await params();
    expect((givenUpItems as Array<{ url: string }>).map((i) => i.url)).toEqual(
      URLS
    );
  }, 60_000);
});
