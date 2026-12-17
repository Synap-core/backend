/**
 * The message fact door's direct-append fallback (no door registered: a
 * process that never imported @synap/events) is NOT silent: it warns once
 * per process, never per message, and never when a door is registered.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  warn: vi.fn(),
  append: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@synap-core/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap-core/core")>()),
  createLogger: () => ({
    info: vi.fn(),
    warn: mocks.warn,
    debug: vi.fn(),
    error: vi.fn(),
  }),
  createSynapEvent: (e: Record<string, unknown>) => ({
    ...e,
    id: "evt-1",
    timestamp: new Date(),
  }),
}));

vi.mock("../repositories/event-repository.js", () => ({
  eventRepository: { append: mocks.append },
}));

const { oweMessageEvent, registerMessageFactDoor } =
  await import("./emit-message-event.js");

const tx = {} as Parameters<typeof oweMessageEvent>[0];
const args = (messageId: string) => ({
  type: "message.sent" as const,
  userId: "u-1",
  channelId: "ch-1",
  messageId,
  data: { authorType: "human" },
});

beforeEach(() => {
  mocks.warn.mockClear();
});

describe("oweMessageEvent: the direct fallback", () => {
  it("with a door registered: owes through it and warns nothing", async () => {
    const owe = vi.fn().mockResolvedValue("owed-1");
    registerMessageFactDoor({ owe, dispatch: vi.fn() });
    const owed = await oweMessageEvent(tx, args("m-0"));
    expect(owed).toEqual({ door: "outbox", owed: "owed-1" });
    expect(owe).toHaveBeenCalledTimes(1);
    expect(mocks.warn).not.toHaveBeenCalled();
  });

  it("with no door: takes the direct path and warns ONCE, not per message", async () => {
    registerMessageFactDoor(null);
    const first = await oweMessageEvent(tx, args("m-1"));
    const second = await oweMessageEvent(tx, args("m-2"));
    expect(first.door).toBe("direct");
    expect(second.door).toBe("direct");
    expect(mocks.warn).toHaveBeenCalledTimes(1);
    expect(mocks.warn).toHaveBeenCalledWith(
      { type: "message.sent" },
      expect.stringContaining("no message fact door registered")
    );
  });
});
