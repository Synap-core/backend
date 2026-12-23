/**
 * A room message reaches the search index (finding ff0173a7). The message
 * writers that owe `message.sent` / `message.received` through the message
 * fact door (`post-message.ts`, `insertChannelMessage`,
 * `persistAssistantReply`, the hub-protocol channel and thread doors) emit
 * nothing else, and a logged fact reaches no reactor: their messages were
 * never indexed, so room search found nothing.
 *
 * Driven end to end through what a writer calls (`oweMessageEvent` in its
 * insert's transaction, `dispatchMessageEvent` after commit), the REAL door
 * registered by @synap/events, the REAL fan-out and the REAL reactors; only
 * the outbox table and the queue are stubbed:
 *   - the delivery enqueues ONE `search-index` upsert of the message in
 *     `messages`, keyed on the fact, and no other job (no automation match,
 *     no webhook);
 *   - a logged fact that is not a message enqueues nothing.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { databaseMock } from "@synap/database/testing";

// The real core validates its config at import (a database URL); nothing
// here connects.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});

const h = vi.hoisted(() => ({
  rows: new Map<string, any>(),
  appended: [] as any[],
  settled: [] as any[],
  send: vi.fn(async (..._args: unknown[]) => "job-id"),
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {},
    // The outbox table: an owed row is held here until it is claimed.
    insertEventOutbox: async (_tx: unknown, rows: any[]) =>
      rows.map((r) => {
        h.rows.set(r.id, {
          ...r,
          seq: h.rows.size + 1,
          eventId: null,
          delivered: [],
          attempts: 1,
          lastError: null,
          claimedUntil: null,
          emittedAt: null,
          parkedAt: null,
        });
        return { id: r.id, createdAt: r.createdAt, duplicate: false };
      }),
    claimOwedEvent: async (_db: unknown, id: string) => h.rows.get(id) ?? null,
    settleOwedEvent: async (_db: unknown, id: string, r: any) => {
      h.settled.push({ id, ...r });
      return { parked: false, settled: true };
    },
    orderOwedEvents: async (_db: unknown, ids: string[]) => ids,
    owedEventLogged: async () => false,
    listDueOwedEvents: async () => [],
    pruneOwedEvents: async () => 0,
    eventRepository: {
      append: async (e: any) => {
        h.appended.push(e);
        return { id: e.id };
      },
    },
  })
);
vi.mock("../boss.js", () => ({ getBoss: () => ({ send: h.send }) }));
vi.mock("../outbound-webhook-subscribers.js", () => ({
  // A subscriber exists: a webhook job WOULD be sent if the reactor ran.
  hasOutboundWebhookSubscriber: async () => true,
}));
vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Importing @synap/events registers the message fact door (owed-events.ts).
const { dispatchOwed, oweEvent } = await import("../owed-events.js");
const { factJobId } = await import("../side-effects.js");
const { oweMessageEvent, dispatchMessageEvent } =
  await import("@synap/database");

const USER = "11111111-1111-4111-8111-111111111111";
const CHANNEL = "22222222-2222-4222-8222-222222222222";
const MESSAGE = "33333333-3333-4333-8333-333333333333";

beforeEach(() => {
  h.rows.clear();
  h.appended.length = 0;
  h.settled.length = 0;
  h.send.mockClear();
});

describe("a message owed through the message fact door is indexed for search", () => {
  it("a posted message (message.sent) enqueues ONE search-index upsert of it, and nothing else", async () => {
    // What post-message.ts does: owe in the insert's transaction, then
    // deliver after commit.
    const owed = await oweMessageEvent({} as never, {
      type: "message.sent",
      userId: USER,
      channelId: CHANNEL,
      messageId: MESSAGE,
      workspaceId: "ws-1",
      data: { role: "assistant" },
    });
    expect(owed.door).toBe("outbox");
    await dispatchMessageEvent(owed);

    // The fact's ONE events row, as before.
    expect(h.appended.map((e) => e.type)).toEqual(["message.sent"]);
    // The index job, and no other queue (no automation match, no webhook).
    expect(h.send.mock.calls.map((c) => c[0])).toEqual(["search-index"]);
    const [, job, options] = h.send.mock.calls[0]!;
    expect(job).toMatchObject({
      collection: "messages",
      operation: "upsert",
      documentId: MESSAGE,
    });
    // Keyed on the fact: a redelivery enqueues nothing new.
    const factId = owed.door === "outbox" ? owed.owed.id : "";
    expect(options).toMatchObject({
      id: factJobId(factId, "search-index", "search-index", 0),
    });
    expect(h.settled[0]).toMatchObject({
      complete: true,
      delivered: ["search-index"],
    });
  });

  it("an inbound message (message.received) is indexed the same way", async () => {
    const owed = await oweMessageEvent({} as never, {
      type: "message.received",
      userId: USER,
      channelId: CHANNEL,
      messageId: MESSAGE,
      data: { authorType: "external" },
    });
    await dispatchMessageEvent(owed);
    expect(
      h.send.mock.calls.map((c) => [c[0], (c[1] as any).documentId])
    ).toEqual([["search-index", MESSAGE]]);
  });

  it("a logged fact that is not a message enqueues nothing", async () => {
    const owed = await oweEvent({} as never, {
      subjectType: "focus_session",
      subjectId: USER,
      action: "update",
      userId: USER,
      data: {},
      delivery: "log",
    });
    await dispatchOwed(owed);
    expect(h.appended).toHaveLength(1);
    expect(h.send).not.toHaveBeenCalled();
  });
});
