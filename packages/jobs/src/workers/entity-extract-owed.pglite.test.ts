/**
 * A feed item's record and the fact that the feed brought it
 * (`feed.new_item`, what a source's items page reads) commit together: one
 * fact per item, none when the record cannot be written, one when the job is
 * delivered twice.
 *
 * Real: the worker, the create door, the owe, on PGlite. Stubbed: the
 * classifier (none configured), the event log, the delivery.
 *
 * NEGATIVE CONTROL: owe on `db` after `commitOwedWrite` and "leaves no
 * record" fails; drop `dedupeKey` and the redelivery case fails.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  refuseOwe: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, { schema: schema as never }),
    EventRepository: class {
      append = async () => undefined;
    },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/events")>();
  return {
    ...actual,
    oweEvent: async (...args: Parameters<typeof actual.oweEvent>) => {
      if (h.refuseOwe) throw new Error("outbox refused");
      return actual.oweEvent(...args);
    },
    dispatchOwed: async () => 0,
  };
});
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultActiveService: async () => ({ endpoint: "", apiKey: "" }),
}));

import { is } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteTableDdl } from "@synap/database/testing/pglite-table-ddl";
import { handleEntityExtract } from "./entity-extract-worker.js";
import { sql as openFloorSql } from "drizzle-orm";
import { registerObjectRoomFloor as registerOpenFloor } from "@synap/database/channel-visibility";

// Who may read is not this suite's subject: the read floor (registered by the
// api in a pod) admits every record here, so a match is judged at all.
registerOpenFloor("entity", () => openFloorSql`true`);

const OWNER = randomUUID();
const SOURCE = randomUUID();
const SUBSCRIPTION = randomUUID();
const FEED = randomUUID();

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;
const owedOf = (type: string) =>
  q<{ type: string; payload: { subjectId: string; delivery: string } }>(
    `select type, payload from event_outbox where type = $1`,
    [type]
  );
const owed = () => owedOf("feed.new_item.completed");
const records = () => q<{ id: string }>(`select id from entities`);

const RUN = randomUUID();
const deliver = (...urls: string[]) =>
  handleEntityExtract({
    data: {
      runId: RUN,
      subscriptionId: SUBSCRIPTION,
      feedId: FEED,
      userId: OWNER,
      items: urls.map((url) => ({ url, title: `Item ${url}` })) as never,
    },
  });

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
    `insert into source_configs (id, user_id, provider_type, name, config) values ($1, $2, 'rss-direct', 'News', '{}'::jsonb)`,
    [SOURCE, OWNER]
  );
}, 120_000);

beforeEach(async () => {
  h.refuseOwe = false;
  await h.client!.exec(
    `delete from event_outbox; delete from entities; delete from entity_identity_signals; delete from source_subscriptions;`
  );
  await q(
    `insert into source_subscriptions (id, user_id, feed_id, source_config_id) values ($1, $2, $3, $4)`,
    [SUBSCRIPTION, OWNER, FEED, SOURCE]
  );
});

describe("a feed item's record and its fact", () => {
  it("one logged fact per item, about the record it made", async () => {
    const out = await deliver("https://a.test/1", "https://a.test/2");
    expect(out).toMatchObject({ ok: true, itemsCreated: 2 });
    const facts = await owed();
    expect(facts.map((f) => [f.type, f.payload.delivery])).toEqual([
      ["feed.new_item.completed", "log"],
      ["feed.new_item.completed", "log"],
    ]);
    expect(facts.map((f) => f.payload.subjectId).sort()).toEqual(
      (await records()).map((r) => r.id).sort()
    );
  });

  it("each new record also owes its `entity.create`, once, as a synced thing", async () => {
    await deliver("https://a.test/1", "https://a.test/2");
    const created = await owedOf("entity.create.completed");
    expect(created.map((f) => f.payload)).toEqual([
      expect.objectContaining({ delivery: "full", origin: "sync" }),
      expect.objectContaining({ delivery: "full", origin: "sync" }),
    ]);
    expect(created.map((f) => f.payload.subjectId).sort()).toEqual(
      (await records()).map((r) => r.id).sort()
    );
  });

  it("a fact that cannot be owed leaves no record", async () => {
    h.refuseOwe = true;
    // The job fails too, so its retry takes the item again.
    await expect(deliver("https://a.test/1")).rejects.toThrow();
    expect(await records()).toEqual([]);
    expect(await owed()).toEqual([]);
  });

  it("a job delivered twice says an item is new once", async () => {
    await deliver("https://a.test/1");
    // The seen list is best-effort: the redelivery finds it unwritten.
    await q(`update source_subscriptions set params = '{}'::jsonb`);
    await deliver("https://a.test/1");
    expect(await owed()).toHaveLength(1);
  });

  it("the run is said once, and what it read is kept on the subscription", async () => {
    await deliver("https://a.test/1");
    await q(`update source_subscriptions set params = '{}'::jsonb`);
    await deliver("https://a.test/1");
    const runs = await owedOf("feed.entity_extract.completed");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.payload).toMatchObject({
      subjectId: RUN,
      delivery: "full",
      data: { subscriptionId: SUBSCRIPTION, itemsReceived: 1 },
    });
    const [sub] = await q<{ params: Record<string, unknown> }>(
      `select params from source_subscriptions`
    );
    expect(sub!.params).toMatchObject({
      lastRead: { runId: RUN, itemsReceived: 1 },
    });
  });
});
