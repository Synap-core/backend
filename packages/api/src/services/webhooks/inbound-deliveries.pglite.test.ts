/**
 * What an inbound webhook source received (`listInboundDeliveries`), on real
 * `webhook_subscriptions` + `inbound_deliveries` tables (PGlite, both derived
 * from the schema):
 *   - newest first, cursor-paged: no row twice, none skipped, a bounded page,
 *     and rows sharing one arrival instant still page cleanly;
 *   - NEVER the payload, in any column of the answer;
 *   - one state per row from the outbox columns (delivered / retrying /
 *     failed / nothing_reacted), the next try only while retrying;
 *   - scoped: another source's deliveries, another owner's rows and a source
 *     asked about through the wrong space are never returned.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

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
  return { ...actual, db: drizzle(client, { schema }) };
});

import { inboundDeliveries, webhookSubscriptions } from "@synap/database";
import { INBOUND_DELIVERY_MAX_ATTEMPTS } from "@synap/database";
import { AUTOMATION_MATCHER_REACTOR_ID } from "@synap/events";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import {
  inboundDeliveryState,
  listInboundDeliveries,
} from "./inbound-deliveries.js";

const WS = randomUUID();
const OTHER_WS = randomUUID();
const OWNER = "owner-1";
const SECRET_BODY = "PAYLOAD-MUST-NEVER-LEAVE";

beforeAll(async () => {
  await h.client!.exec(
    pgliteSchemaDdl([webhookSubscriptions, inboundDeliveries])
  );
});

async function source(userId = OWNER, workspaceId = WS) {
  const id = randomUUID();
  await h.client!.query(
    `INSERT INTO webhook_subscriptions (id, user_id, name, url, event_types, secret, direction, workspace_id)
     VALUES ($1, $2, $3, NULL, '{}', 's', 'inbound', $4)`,
    [id, userId, `src-${id.slice(0, 4)}`, workspaceId]
  );
  return id;
}

async function delivery(
  subscriptionId: string,
  over: {
    userId?: string;
    event?: string | null;
    at?: string;
    dispatchedAt?: string | null;
    attempts?: number;
    lastError?: string | null;
    claimedUntil?: string | null;
    delivered?: string[];
    arrival?: unknown;
  } = {}
) {
  const id = randomUUID();
  await h.client!.query(
    `INSERT INTO inbound_deliveries (id, subscription_id, user_id, workspace_id, delivery_id, event, payload, delivered, attempts, last_error, claimed_until, dispatched_at, received_at, arrival)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::text[], $9, $10, $11, $12, $13, $14::jsonb)`,
    [
      id,
      subscriptionId,
      over.userId ?? OWNER,
      WS,
      `d-${id.slice(0, 6)}`,
      over.event === undefined ? "push" : over.event,
      JSON.stringify({ secret: SECRET_BODY }),
      over.delivered ?? [AUTOMATION_MATCHER_REACTOR_ID],
      over.attempts ?? 0,
      over.lastError ?? null,
      over.claimedUntil ?? null,
      over.dispatchedAt === undefined
        ? "2026-12-22T10:00:01Z"
        : over.dispatchedAt,
      over.at ?? "2026-12-22T10:00:00Z",
      over.arrival === undefined ? null : JSON.stringify(over.arrival),
    ]
  );
  return id;
}

describe("inboundDeliveryState", () => {
  const base = { dispatchedAt: null, attempts: 0, handedToRules: false };
  it("is retrying while owed under the cap, failed at the cap", () => {
    expect(inboundDeliveryState(base)).toBe("retrying");
    expect(
      inboundDeliveryState({
        ...base,
        attempts: INBOUND_DELIVERY_MAX_ATTEMPTS - 1,
      })
    ).toBe("retrying");
    expect(
      inboundDeliveryState({
        ...base,
        attempts: INBOUND_DELIVERY_MAX_ATTEMPTS,
      })
    ).toBe("failed");
  });
  it("is delivered or nothing_reacted once dispatched", () => {
    const done = { ...base, dispatchedAt: new Date() };
    expect(inboundDeliveryState({ ...done, handedToRules: true })).toBe(
      "delivered"
    );
    expect(inboundDeliveryState(done)).toBe("nothing_reacted");
  });
});

describe("listInboundDeliveries", () => {
  it("pages newest first with no row twice or skipped, bounded by the limit", async () => {
    const src = await source();
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push(await delivery(src, { at: `2026-12-22T10:00:0${i}.123456Z` }));
    }
    // Newest first: the last inserted is first.
    const expected = [...ids].reverse();
    const p1 = await listInboundDeliveries({
      id: src,
      workspaceId: WS,
      limit: 2,
    });
    expect(p1.rows.map((r) => r.id)).toEqual(expected.slice(0, 2));
    expect(p1.nextCursor).not.toBeNull();
    const p2 = await listInboundDeliveries({
      id: src,
      workspaceId: WS,
      limit: 2,
      cursor: p1.nextCursor!,
    });
    expect(p2.rows.map((r) => r.id)).toEqual(expected.slice(2, 4));
    const p3 = await listInboundDeliveries({
      id: src,
      workspaceId: WS,
      limit: 2,
      cursor: p2.nextCursor!,
    });
    expect(p3.rows.map((r) => r.id)).toEqual(expected.slice(4));
    expect(p3.nextCursor).toBeNull();
  });

  it("pages rows that arrived in the same instant without dropping or repeating one", async () => {
    const src = await source();
    const at = "2026-12-22T11:00:00.654321Z";
    const ids = [
      await delivery(src, { at }),
      await delivery(src, { at }),
      await delivery(src, { at }),
    ];
    const seen: string[] = [];
    let cursor: { at: string; id: string } | undefined;
    for (let i = 0; i < 5; i++) {
      const page = await listInboundDeliveries({
        id: src,
        workspaceId: WS,
        limit: 1,
        cursor,
      });
      seen.push(...page.rows.map((r) => r.id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    expect([...seen].sort()).toEqual([...ids].sort());
  });

  it("clamps an oversized limit", async () => {
    const src = await source();
    for (let i = 0; i < 3; i++) await delivery(src);
    const page = await listInboundDeliveries({
      id: src,
      workspaceId: WS,
      limit: 100000,
    });
    expect(page.rows).toHaveLength(3);
  });

  it("never returns the payload, in any field", async () => {
    const src = await source();
    await delivery(src);
    const page = await listInboundDeliveries({ id: src, workspaceId: WS });
    expect(page.rows).toHaveLength(1);
    expect(JSON.stringify(page)).not.toContain(SECRET_BODY);
    expect(Object.keys(page.rows[0]!).sort()).toEqual([
      "arrival",
      "attempts",
      "deliveryId",
      "event",
      "id",
      "lastError",
      "nextTryAt",
      "receivedAt",
      "state",
    ]);
  });

  it("returns what a delivery became (its arrival), null for a plain source", async () => {
    const src = await source();
    const arrival = {
      kind: "fact",
      type: "dev.pr_opened",
      subjectType: "pull_request",
      subjectRef: "Synap-core/backend#7",
      link: "https://github.com/Synap-core/backend/pull/7",
    };
    await delivery(src, { at: "2026-12-22T10:00:00Z" });
    await delivery(src, { at: "2026-12-22T10:00:05Z", arrival });
    const page = await listInboundDeliveries({ id: src, workspaceId: WS });
    expect(page.rows.map((r) => r.arrival)).toEqual([arrival, null]);
  });

  it("reads each state from the outbox columns", async () => {
    const src = await source();
    const next = "2026-12-22T12:00:00.000Z";
    const delivered = await delivery(src, { at: "2026-12-22T10:00:01Z" });
    const retrying = await delivery(src, {
      at: "2026-12-22T10:00:02Z",
      dispatchedAt: null,
      attempts: 2,
      lastError: "queue unavailable",
      claimedUntil: next,
      delivered: [],
    });
    const failed = await delivery(src, {
      at: "2026-12-22T10:00:03Z",
      dispatchedAt: null,
      attempts: INBOUND_DELIVERY_MAX_ATTEMPTS,
      lastError: "automation-trigger-match",
      claimedUntil: next,
      delivered: [],
    });
    const nothing = await delivery(src, {
      at: "2026-12-22T10:00:04Z",
      delivered: [],
      lastError: "the inbound source has no space, so no automation can fire",
    });
    const page = await listInboundDeliveries({ id: src, workspaceId: WS });
    const by = new Map(page.rows.map((r) => [r.id, r]));
    expect(by.get(delivered)).toMatchObject({
      state: "delivered",
      nextTryAt: null,
    });
    expect(by.get(retrying)).toMatchObject({
      state: "retrying",
      attempts: 2,
      lastError: "queue unavailable",
    });
    expect(by.get(retrying)!.nextTryAt?.toISOString()).toBe(next);
    expect(by.get(failed)).toMatchObject({
      state: "failed",
      lastError: "automation-trigger-match",
      nextTryAt: null,
    });
    expect(by.get(nothing)).toMatchObject({ state: "nothing_reacted" });
  });

  it("returns only this source's deliveries, owned by its owner", async () => {
    const mine = await source();
    const theirs = await source("owner-2");
    const own = await delivery(mine);
    await delivery(theirs, { userId: "owner-2" });
    // A row of another owner on MY source (cannot be written by the door) is floored out.
    await delivery(mine, { userId: "owner-2" });
    const page = await listInboundDeliveries({ id: mine, workspaceId: WS });
    expect(page.rows.map((r) => r.id)).toEqual([own]);
  });

  it("refuses a source asked about through another space, or one that is not inbound", async () => {
    const src = await source();
    await delivery(src);
    await expect(
      listInboundDeliveries({ id: src, workspaceId: OTHER_WS })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      listInboundDeliveries({ id: randomUUID(), workspaceId: WS })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const outbound = randomUUID();
    await h.client!.query(
      `INSERT INTO webhook_subscriptions (id, user_id, name, url, event_types, secret, direction, workspace_id)
       VALUES ($1, $2, 'out', 'https://x.test', '{a}', 's', 'outbound', $3)`,
      [outbound, OWNER, WS]
    );
    await expect(
      listInboundDeliveries({ id: outbound, workspaceId: WS })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
