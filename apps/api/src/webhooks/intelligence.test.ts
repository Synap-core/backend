/**
 * The intelligence callback OWES its fact (durable events E-δ1, the doors
 * from outside): `inbox_item.analyzed` is owed through the REAL `oweEvent`,
 * keyed on the item and the analysis request, in its own transaction, then
 * delivered.
 *  - a retried callback (same request) owes ONE fact; another request on the
 *    same item owes its own;
 *  - a fact that cannot be owed answers 5xx, so the service retries (it used
 *    to answer 200 and lose it);
 *  - an item the pod does not hold owes nothing (404).
 * The outbox's unique key is simulated here (a dedupe key already owed comes
 * back `duplicate`); on a real table it is pinned by
 * `agent-runs.keyed-once.pglite.test.ts`.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const ITEM = "44444444-4444-4444-8444-444444444444";
const OWNER = "user-owner";

const h = vi.hoisted(() => ({
  // The real core validates its config at import; nothing here connects.
  _env: (process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none"),
  owed: [] as Array<Record<string, unknown>>,
  keys: new Set<string>(),
  dispatched: [] as unknown[],
  failOwe: false,
  item: { userId: "user-owner" } as { userId: string } | undefined,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, {
    db: {
      query: { inboxItems: { findFirst: async () => h.item } },
      transaction: async (fn: (tx: unknown) => unknown) => fn({}),
    },
    insertEventOutbox: async (_tx: unknown, rows: any[]) => {
      if (h.failOwe) throw new Error("db down");
      return rows.map((r) => {
        if (r.dedupeKey && h.keys.has(r.dedupeKey)) {
          return { id: "first", createdAt: r.createdAt, duplicate: true };
        }
        if (r.dedupeKey) h.keys.add(r.dedupeKey);
        h.owed.push(r);
        return { id: r.id, createdAt: r.createdAt, duplicate: false };
      });
    },
  });
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async (owed: unknown) => {
    h.dispatched.push(owed);
    return 1;
  },
}));

import { intelligenceWebhookRouter } from "./intelligence.js";

const TOKEN = "intelligence-test-token";

beforeEach(() => {
  process.env.INTELLIGENCE_SERVICE_API_KEY = TOKEN;
  h.owed = [];
  h.keys.clear();
  h.dispatched = [];
  h.failOwe = false;
  h.item = { userId: OWNER };
});

function callback(requestId: string, itemId = ITEM) {
  return intelligenceWebhookRouter.request("/callback", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      Authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      requestId,
      itemId,
      analysis: { priority: "high", tags: ["invoice"] },
    }),
  });
}

describe("intelligence callback: the analysis is owed once", () => {
  it("owes inbox_item.analyzed for the item's owner, keyed, delivered full", async () => {
    const res = await callback("req-1");
    expect(res.status).toBe(200);
    expect(h.owed).toHaveLength(1);
    const row = h.owed[0] as any;
    expect(row.type).toBe("inbox_item.analyzed.completed");
    expect(row.userId).toBe(OWNER);
    expect(row.dedupeKey).toBe(`inbox_item.analyzed:${ITEM}:req-1`);
    expect(row.payload.delivery).toBe("full");
    expect(row.payload.data).toEqual({
      requestId: "req-1",
      analysis: { priority: "high", tags: ["invoice"] },
    });
    expect(h.dispatched).toHaveLength(1);
  });

  it("a retried callback (same request) owes nothing more", async () => {
    await callback("req-2");
    const retry = await callback("req-2");
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ success: true, duplicate: true });
    expect(h.owed).toHaveLength(1);
  });

  it("another request on the same item owes its own fact", async () => {
    await callback("req-3");
    await callback("req-4");
    expect(h.owed).toHaveLength(2);
  });

  it("a fact that cannot be owed answers 5xx (the service retries), never 200", async () => {
    h.failOwe = true;
    const res = await callback("req-5");
    expect(res.status).toBe(500);
    expect(h.dispatched).toHaveLength(0);
  });

  it("an item the pod does not hold owes nothing", async () => {
    h.item = undefined;
    const res = await callback("req-6");
    expect(res.status).toBe(404);
    expect(h.owed).toHaveLength(0);
  });

  it("an oversized or empty request id is a 400, never a 500 from the index", async () => {
    for (const requestId of ["x".repeat(257), ""]) {
      const res = await callback(requestId);
      expect(res.status).toBe(400);
    }
    expect(h.owed).toHaveLength(0);
  });
});
