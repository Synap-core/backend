/**
 * The n8n inbox door stores before it acknowledges (decision E7 of the
 * durable-events plan 0cd0e3bc; E8 "n8n persists its item"). Each valid item
 * is written to `inbound_deliveries` (`source = 'n8n'`, 0500) before the
 * answer and fanned out from the stored row; an item it could not store
 * answers 500 so n8n retries. It used to answer 200 even when the queue was
 * down, with the item living only inside the job.
 *
 * NEGATIVE CONTROL: drop `if (!member)` in the door and the outsider test
 * stores an item.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  stored: [] as Array<Record<string, unknown>>,
  dispatched: [] as string[],
  failStore: false,
  /** delivery ids already stored (a resend). */
  seen: new Set<string>(),
  /** People the pod knows, and the spaces each is a member of. */
  members: new Map<string, string[]>(),
}));

vi.mock("@synap/database", async (importOriginal) => {
  const { databaseMock } = await import("@synap/database/testing");
  return databaseMock(importOriginal, {
    db: {
      query: {
        users: {
          findFirst: async (query: { where: { val: string } }) =>
            h.members.has(query.where.val)
              ? { id: query.where.val }
              : undefined,
        },
      },
    },
    eq: (_col: unknown, val: string) => ({ val }),
    getWorkspaceMembership: async (
      _db: unknown,
      workspaceId: string,
      userId: string
    ) =>
      h.members.get(userId)?.includes(workspaceId) ? { role: "editor" } : null,
    recordInboundDelivery: async (
      _db: unknown,
      input: Record<string, unknown>
    ) => {
      if (h.failStore) throw new Error("db down");
      const key = String(input.deliveryId);
      if (h.seen.has(key)) return { id: `row-${key}`, duplicate: true };
      h.seen.add(key);
      h.stored.push(input);
      return { id: `row-${key}`, duplicate: false };
    },
  });
});
vi.mock("@synap/events", () => ({
  N8N_INBOX_SOURCE: "n8n",
  inboundFailureText: (err: unknown) => String(err),
  dispatchInboundDelivery: async (id: string) => {
    h.dispatched.push(id);
    return true;
  },
}));

import { n8nWebhookRouter } from "./n8n.js";

const SECRET = "n8n-test-secret";
const WS = "33333333-3333-4333-8333-333333333333";
const WS2 = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  process.env.N8N_WEBHOOK_SECRET = SECRET;
  h.stored = [];
  h.dispatched = [];
  h.failStore = false;
  h.seen.clear();
  h.members = new Map([["user-1", [WS, WS2]]]);
});

const item = (externalId: string) => ({
  provider: "gmail",
  account: "me@example.com",
  externalId,
  type: "email",
  title: `Mail ${externalId}`,
  timestamp: "2026-12-09T10:00:00.000Z",
  data: { from: "a@example.com" },
});

function post(items: unknown[], workspaceId = WS, userId = "user-1") {
  return n8nWebhookRouter.request("/inbox", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "X-Webhook-Secret": SECRET,
      "X-User-Id": userId,
      "X-Workspace-Id": workspaceId,
    },
    body: JSON.stringify({ items }),
  });
}

describe("POST /webhooks/n8n/inbox", () => {
  it("answers 500 when an item could not be stored, so n8n retries", async () => {
    h.failStore = true;
    const res = await post([item("m1")]);
    expect(res.status).toBe(500);
    expect(h.dispatched).toEqual([]);
  });

  it("stores each item before answering 200, then fans it out from the row", async () => {
    const res = await post([item("m1"), item("m2")]);
    expect(res.status).toBe(200);
    expect(h.stored).toHaveLength(2);
    expect(h.stored[0]).toMatchObject({
      source: "n8n",
      userId: "user-1",
      workspaceId: WS,
      deliveryId: `gmail:me@example.com:${WS}:m1`,
      event: "inbox_item",
    });
    expect(h.dispatched).toEqual([
      `row-gmail:me@example.com:${WS}:m1`,
      `row-gmail:me@example.com:${WS}:m2`,
    ]);
  });

  it("stores a resent item once and fires it once", async () => {
    await post([item("m1")]);
    const again = await post([item("m1")]);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ stored: 0, deduped: 1 });
    expect(h.dispatched).toHaveLength(1);
  });

  it("fires the same item posted to two spaces in both", async () => {
    const a = await post([item("m1")], WS);
    const b = await post([item("m1")], WS2);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await b.json()).toMatchObject({ stored: 1, deduped: 0 });
    expect(h.stored.map((r) => r.workspaceId)).toEqual([WS, WS2]);
    expect(h.dispatched).toHaveLength(2);
  });

  it("answers 400 for an invalid item, after storing the valid ones", async () => {
    const res = await post([item("m1"), { provider: "gmail" }]);
    expect(res.status).toBe(400);
    expect(h.stored).toHaveLength(1);
    expect(h.dispatched).toHaveLength(1);
  });

  it("refuses a person the pod does not know, and one who is not a member, storing nothing", async () => {
    h.members.set("outsider", []);
    const unknown = await post([item("m1")], WS, "nobody");
    const outsider = await post([item("m1")], WS, "outsider");
    expect(unknown.status).toBe(403);
    expect(outsider.status).toBe(403);
    // The same answer, so it does not say which accounts exist.
    expect(await outsider.json()).toEqual(await unknown.json());
    expect(h.stored).toEqual([]);
    expect(h.dispatched).toEqual([]);
  });

  it("refuses a workspace header that is not a UUID", async () => {
    const res = await post([item("m1")], "not-a-uuid");
    expect(res.status).toBe(400);
    expect(h.stored).toEqual([]);
  });
});
