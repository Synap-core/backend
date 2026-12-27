import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock the DB client so these run without a live Postgres. `insertResult`
// controls whether the insert "lands" (fresh id) or conflicts
// (`onConflictDoNothing` no-op → empty array), mirroring the real driver's
// two outcomes.
let insertResult: Array<{ id: string }> = [];
let capturedValues: Record<string, unknown> | null = null;

const fakeTx = {
  insert: () => ({
    values: (v: Record<string, unknown>) => {
      capturedValues = v;
      return {
        onConflictDoNothing: () => ({
          returning: () => Promise.resolve(insertResult),
        }),
      };
    },
  }),
};
vi.mock("../client-pg.js", () => ({
  getDb: async () => ({
    // The insert and its owed fact run in ONE transaction (W-b).
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
  }),
}));

vi.mock("./mirror-to-external.js", () => ({
  mirrorMessageToBoundExternal: vi
    .fn()
    .mockResolvedValue({ mirrored: false, reason: "no-bound-external" }),
}));

const OWED = { door: "outbox", owed: "owed-1" };
const oweMessageEventMock = vi.fn().mockResolvedValue(OWED);
const dispatchMessageEventMock = vi.fn().mockResolvedValue(undefined);
vi.mock("./emit-message-event.js", () => ({
  oweMessageEvent: (...args: unknown[]) => oweMessageEventMock(...args),
  dispatchMessageEvent: (...args: unknown[]) =>
    dispatchMessageEventMock(...args),
}));

const { insertChannelMessage } = await import("./insert-channel-message.js");
const { mirrorMessageToBoundExternal } =
  await import("./mirror-to-external.js");
const mirrorMock = vi.mocked(mirrorMessageToBoundExternal);

beforeEach(() => {
  insertResult = [];
  capturedValues = null;
  oweMessageEventMock.mockClear();
  dispatchMessageEventMock.mockClear();
  mirrorMock.mockClear();
});

describe("insertChannelMessage — keystone fact write", () => {
  it("owes message.sent in the insert's transaction when it lands a new row, then dispatches it", async () => {
    insertResult = [{ id: "msg-1" }];
    const result = await insertChannelMessage({
      channelId: "ch-1",
      content: "hello",
      userId: "u-1",
    });

    expect(result.messageId).toBe("msg-1");
    expect(oweMessageEventMock).toHaveBeenCalledTimes(1);
    expect(oweMessageEventMock).toHaveBeenCalledWith(
      fakeTx,
      expect.objectContaining({
        type: "message.sent",
        userId: "u-1",
        channelId: "ch-1",
        messageId: "msg-1",
        data: expect.objectContaining({
          authorType: capturedValues?.authorType,
          role: capturedValues?.role,
        }),
      })
    );
    expect(dispatchMessageEventMock).toHaveBeenCalledWith(OWED);
    // The outside copy is enqueued by the same transaction.
    expect(mirrorMock).toHaveBeenCalledTimes(1);
    expect(mirrorMock.mock.calls[0]![0].tx).toBe(fakeTx);
  });

  it("owes NOTHING when the insert conflicts (onConflictDoNothing no-op)", async () => {
    insertResult = []; // conflict: returning() yields nothing
    const result = await insertChannelMessage({
      channelId: "ch-1",
      content: "hello",
      userId: "u-1",
      id: "deterministic-id",
    });

    expect(result.messageId).toBeUndefined();
    expect(result.mirrorReason).toBe("duplicate-insert-skipped");
    expect(oweMessageEventMock).not.toHaveBeenCalled();
    expect(mirrorMock).not.toHaveBeenCalled();
    expect(dispatchMessageEventMock).toHaveBeenCalledWith(null);
  });
});
