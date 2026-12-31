/**
 * What ONE source brought since it was last read (Sources slice S6b), on
 * PGlite with every schema table (DDL derived from the schema):
 *
 *   - only the source's own subscriptions' items, newest first, keyset-paged
 *     with no repeat and no skip; `since = readThrough` returns nothing new;
 *   - an item whose record a dedup merge made point elsewhere still appears
 *     (it is keyed on the event's subscription, never on the entity's source);
 *   - a missing, another user's or the relay credential source is not found;
 *     a record the caller cannot see is left out;
 *   - `since` is clamped to 90 days back and `limit` to 1..100;
 *   - on a shared source, a member never sees an item whose arrival event is
 *     the owner's private record, even when the record itself is shared.
 */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it, vi } from "vitest";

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

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { AccessContext } from "../../access/index.js";
import { readSourceItems } from "./source-items.js";

const NOW = new Date("2026-12-18T12:00:00.000Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

const OWNER = "user-owner";
const OTHER = "user-other";
const id = () => randomUUID();
const WS = id();
const SRC_SHARED = id();
const SUB_SHARED = id();
const SRC_A = id();
const SRC_B = id();
const SRC_OTHER = id();
const SRC_RELAY = id();
const SUB_A1 = id();
const SUB_A2 = id();
const SUB_B = id();
const SUB_OTHER = id();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const access = AccessContext.agent({ userId: OWNER });
const read = (over: Partial<Parameters<typeof readSourceItems>[0]> = {}) =>
  readSourceItems({ sourceConfigId: SRC_A, access, now: NOW, ...over });

async function entity(userId = OWNER, title = "Entity") {
  const eid = id();
  await q(
    `insert into entities (id, user_id, title, workspace_id) values ($1, $2, $3, null)`,
    [eid, userId, title]
  );
  return eid;
}

async function item(o: {
  sub: string;
  entityId: string;
  at: Date;
  userId?: string;
  title?: string;
  workspaceId?: string | null;
}) {
  await q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id)
     values ($1, $2, 'feed.new_item.completed', $3, 'feed', $4::jsonb, $5, $6)`,
    [
      id(),
      o.at.toISOString(),
      o.entityId,
      JSON.stringify({
        entityId: o.entityId,
        subscriptionId: o.sub,
        title: o.title ?? "t",
        url: `https://example.test/${o.entityId}`,
        relevanceScore: 0.5,
      }),
      o.userId ?? OWNER,
      o.workspaceId ?? null,
    ]
  );
}

const ents: Record<string, string> = {};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  // The access floor's pod-level branch admits a row with no workspace only
  // to a pod READER (a `users` row): without them, owner-private rows hide.
  for (const user of [OWNER, OTHER]) {
    await q(`insert into users (id, user_type) values ($1, 'human')`, [user]);
  }
  for (const [sid, user, name, type] of [
    [SRC_A, OWNER, "Source A", "rss-direct"],
    [SRC_B, OWNER, "Source B", "rss-direct"],
    [SRC_OTHER, OTHER, "Other's", "rss-direct"],
    [SRC_RELAY, OWNER, "Synap Relay (CP-managed)", "cp-relay"],
  ]) {
    await q(
      `insert into source_configs (id, user_id, provider_type, name, config) values ($1,$2,$3,$4,'{}'::jsonb)`,
      [sid, user, type, name]
    );
  }
  for (const [sub, src, user] of [
    [SUB_A1, SRC_A, OWNER],
    [SUB_A2, SRC_A, OWNER],
    [SUB_B, SRC_B, OWNER],
    [SUB_OTHER, SRC_OTHER, OTHER],
  ]) {
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id) values ($1,$2,$3,$4)`,
      [sub, user, id(), src]
    );
  }
  // Source A: five items over two subscriptions, one minute apart (newest a5).
  for (let n = 1; n <= 5; n++) {
    ents[`a${n}`] = await entity(OWNER, `A${n}`);
    await item({
      sub: n % 2 ? SUB_A1 : SUB_A2,
      entityId: ents[`a${n}`]!,
      at: ago((6 - n) * MIN),
    });
  }
  // Source B's item must never show under A.
  ents.b = await entity(OWNER, "B");
  await item({ sub: SUB_B, entityId: ents.b!, at: ago(30_000) });
  // A dedup merge: the item points at an older record whose own
  // `properties.source` names something else; it still appears.
  ents.merged = await entity(OWNER, "Merged");
  await q(
    `update entities set properties = '{"source":"elsewhere"}'::jsonb where id = $1`,
    [ents.merged]
  );
  await item({ sub: SUB_A1, entityId: ents.merged!, at: ago(10 * MIN) });
  // A record the caller cannot see (another user's, owner-private).
  ents.hidden = await entity(OTHER, "Hidden");
  await item({ sub: SUB_A1, entityId: ents.hidden!, at: ago(20 * MIN) });
  // Older than the 90-day floor, and a lone item at 60 days.
  ents.ancient = await entity(OWNER, "Ancient");
  await item({ sub: SUB_A1, entityId: ents.ancient!, at: ago(100 * DAY) });
  ents.sixty = await entity(OWNER, "Sixty");
  await item({ sub: SUB_A1, entityId: ents.sixty!, at: ago(60 * DAY) });
  // Another user's source.
  ents.other = await entity(OTHER, "Other");
  await item({
    sub: SUB_OTHER,
    entityId: ents.other!,
    at: ago(MIN),
    userId: OTHER,
  });
});

describe("readSourceItems", () => {
  it("on a shared source, leaves out an item whose arrival event is another subscriber's private record", async () => {
    // The owner's source sits in a space both people are in, and the other
    // person subscribes to it too. Their two items land as records in the
    // space; one arrival event is in the space, one is their private record.
    // The source and the records admit both: only the events floor tells them
    // apart.
    await q(
      `insert into workspaces (id, name, owner_id) values ($1, 'Shared', $2)`,
      [WS, OWNER]
    );
    for (const [user, role] of [
      [OWNER, "owner"],
      [OTHER, "editor"],
    ]) {
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
        [id(), WS, user, role]
      );
    }
    await q(
      `insert into source_configs (id, user_id, workspace_id, provider_type, name, config) values ($1, $2, $3, 'rss-direct', 'Shared source', '{}'::jsonb)`,
      [SRC_SHARED, OWNER, WS]
    );
    await q(
      `insert into source_subscriptions (id, user_id, feed_id, source_config_id) values ($1, $2, $3, $4)`,
      [SUB_SHARED, OTHER, id(), SRC_SHARED]
    );
    for (const [title, eventWs] of [
      ["In the space", WS],
      ["Private arrival", null],
    ] as const) {
      const eid = id();
      await q(
        `insert into entities (id, user_id, title, workspace_id) values ($1, $2, $3, $4)`,
        [eid, OTHER, title, WS]
      );
      await item({
        sub: SUB_SHARED,
        entityId: eid,
        at: ago(2 * MIN),
        title,
        userId: OTHER,
        workspaceId: eventWs,
      });
    }
    const out = await read({ sourceConfigId: SRC_SHARED, since: ago(DAY) });
    if (!out.ok) throw new Error(out.error);
    expect(out.items.map((i) => i.title)).toEqual(["In the space"]);
  });

  it("returns only this source's items, newest first, with the merged one and without the unseen one", async () => {
    const out = await read({ since: ago(DAY) });
    if (!out.ok) throw new Error(out.error);
    expect(out.items.map((i) => i.title)).toEqual([
      "A5",
      "A4",
      "A3",
      "A2",
      "A1",
      "Merged",
    ]);
    expect(out.items.map((i) => i.entityId)).not.toContain(ents.hidden);
    expect(out.items[0]).toMatchObject({
      url: `https://example.test/${ents.a5}`,
      relevanceScore: 0.5,
    });
    expect(out.nextCursor).toBeNull();
  });

  it("pages with no repeat and no skip, and since = readThrough returns nothing new", async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let readThrough: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const out = await read({ since: ago(DAY), limit: 2, cursor });
      if (!out.ok) throw new Error(out.error);
      if (!cursor) readThrough = out.readThrough;
      else expect(out.readThrough).toBeNull();
      seen.push(...out.items.map((i) => i.title));
      if (!out.nextCursor) break;
      cursor = out.nextCursor;
    }
    // The hidden record's event sits in a page: that page is one shorter.
    expect(seen).toEqual(["A5", "A4", "A3", "A2", "A1", "Merged"]);
    expect(new Set(seen).size).toBe(seen.length);
    expect(readThrough).not.toBeNull();
    const again = await read({ since: new Date(readThrough!) });
    expect(again).toMatchObject({ ok: true, items: [] });
  });

  it("a cursor carries its window: paging with the cursor alone keeps `since`, and a different `since` is refused", async () => {
    // A 90-day window holds "Sixty"; the 7-day default does not. Page one
    // names the window, every later page passes the cursor ONLY.
    const first = await read({ since: ago(90 * DAY), limit: 3 });
    if (!first.ok) throw new Error(first.error);
    const seen = first.items.map((i) => i.title);
    let cursor = first.nextCursor ?? undefined;
    for (let guard = 0; cursor && guard < 10; guard++) {
      const out = await read({ cursor, limit: 3 });
      if (!out.ok) throw new Error(out.error);
      seen.push(...out.items.map((i) => i.title));
      cursor = out.nextCursor ?? undefined;
    }
    expect(seen).toContain("Sixty");
    expect(new Set(seen).size).toBe(seen.length);

    // The same window passed again is accepted; another one is refused.
    const same = await read({
      since: ago(90 * DAY),
      cursor: first.nextCursor!,
    });
    expect(same.ok).toBe(true);
    expect(
      await read({ since: ago(DAY), cursor: first.nextCursor! })
    ).toMatchObject({ ok: false, reason: "bad_cursor" });
  });

  it("is not found for a missing source, another user's, the relay credential; a bad cursor is refused", async () => {
    for (const sourceConfigId of [id(), SRC_OTHER, SRC_RELAY, "nope"]) {
      expect(await read({ sourceConfigId })).toMatchObject({
        ok: false,
        reason: "not_found",
      });
    }
    expect(await read({ cursor: "garbage" })).toMatchObject({
      ok: false,
      reason: "bad_cursor",
    });
  });

  it("clamps since to 90 days back (a 100-day item never shows, a 60-day one does)", async () => {
    const out = await read({ since: ago(365 * DAY) });
    if (!out.ok) throw new Error(out.error);
    const titles = out.items.map((i) => i.title);
    expect(titles).toContain("Sixty");
    expect(titles).not.toContain("Ancient");
    // Default window is 7 days: the 60-day item is outside it.
    const dflt = await read();
    if (!dflt.ok) throw new Error(dflt.error);
    expect(dflt.items.map((i) => i.title)).not.toContain("Sixty");
  });

  it("clamps limit to 1..100", async () => {
    const low = await read({ since: ago(DAY), limit: 0 });
    if (!low.ok) throw new Error(low.error);
    expect(low.items.length).toBeLessThanOrEqual(1);
    expect(low.nextCursor).not.toBeNull();
    const high = await read({ since: ago(DAY), limit: 100000 });
    expect(high).toMatchObject({ ok: true, nextCursor: null });
  });
});
