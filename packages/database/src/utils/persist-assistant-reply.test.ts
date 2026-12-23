import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the DB client so these run without a live Postgres — we assert on the
// exact row values the helper would insert, not on persistence.
let capturedInsert: Record<string, unknown> | null = null;
let updateCalled = false;

const fakeTx = {
  insert: () => ({
    values: (v: Record<string, unknown>) => {
      capturedInsert = v;
      return Promise.resolve();
    },
  }),
  update: () => ({
    set: () => ({
      where: () => {
        updateCalled = true;
        return Promise.resolve();
      },
    }),
  }),
};
vi.mock("../client-pg.js", () => ({
  db: {
    // The reply, the channel bump and the owed fact: ONE transaction (W-b).
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
  },
}));

// Mock the keystone fact door so these tests assert on the calls, not a live
// outbox/DB write.
const OWED = { door: "outbox", owed: "owed-1" };
const oweMessageEventMock = vi.fn().mockResolvedValue(OWED);
const dispatchMessageEventMock = vi.fn().mockResolvedValue(undefined);
vi.mock("./emit-message-event.js", () => ({
  oweMessageEvent: (...args: unknown[]) => oweMessageEventMock(...args),
  dispatchMessageEvent: (...args: unknown[]) =>
    dispatchMessageEventMock(...args),
}));

const { persistAssistantReply } = await import("./persist-assistant-reply.js");
const { computeMessageHash } = await import("./message-hash.js");

beforeEach(() => {
  capturedInsert = null;
  updateCalled = false;
  oweMessageEventMock.mockClear();
  dispatchMessageEventMock.mockClear();
});

describe("persistAssistantReply", () => {
  it("derives previousHash from userMessageId+triggerContent and chains the hash", async () => {
    const r = await persistAssistantReply({
      channelId: "ch",
      userId: "u",
      content: "pong",
      userMessageId: "umsg",
      triggerContent: "ping",
      metadata: { a: 1 },
    });
    const expectedPrev = computeMessageHash("umsg", "ping");
    expect(r.previousHash).toBe(expectedPrev);
    expect(r.hash).toBe(
      computeMessageHash(r.assistantId, "pong", expectedPrev)
    );
    expect(capturedInsert!.previousHash).toBe(expectedPrev);
    expect(capturedInsert!.hash).toBe(r.hash);
    expect(capturedInsert!.metadata).toEqual({ a: 1 });
    expect(updateCalled).toBe(true); // channels.updatedAt bumped
    // Keystone fact: owed in the reply's transaction on every reply this
    // writer produces, then dispatched after commit.
    expect(oweMessageEventMock).toHaveBeenCalledTimes(1);
    expect(oweMessageEventMock).toHaveBeenCalledWith(
      fakeTx,
      expect.objectContaining({
        type: "message.sent",
        userId: "u",
        channelId: "ch",
        messageId: r.assistantId,
        data: expect.objectContaining({ authorType: "ai_agent" }),
      })
    );
    expect(dispatchMessageEventMock).toHaveBeenCalledWith(OWED);
  });

  it("uses an explicit previousHash override (discord inbound-hash path)", async () => {
    const r = await persistAssistantReply({
      channelId: "ch",
      userId: "u",
      content: "hi",
      previousHash: "inbound-hash",
    });
    expect(r.previousHash).toBe("inbound-hash");
    expect(r.hash).toBe(
      computeMessageHash(r.assistantId, "hi", "inbound-hash")
    );
  });

  it("throws when neither previousHash nor userMessageId+triggerContent is given", async () => {
    await expect(
      persistAssistantReply({ channelId: "ch", userId: "u", content: "x" })
    ).rejects.toThrow(/previousHash or userMessageId/);
  });

  it("omits metadata / sessionId / routed / messageCategory when not provided", async () => {
    await persistAssistantReply({
      channelId: "ch",
      userId: "u",
      content: "x",
      previousHash: "p",
    });
    expect("metadata" in capturedInsert!).toBe(false); // NULL column, not {}
    expect("sessionId" in capturedInsert!).toBe(false);
    expect("routedTeammateId" in capturedInsert!).toBe(false);
    expect("messageCategory" in capturedInsert!).toBe(false);
  });
});
