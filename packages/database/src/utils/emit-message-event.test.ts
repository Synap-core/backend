/**
 * The message fact door is injected by @synap/events. A process that never
 * loaded it must not write a message whose fact nobody will ever hear: the owe
 * throws, naming the missing registration, and the message rolls back.
 */
import { describe, expect, it, vi } from "vitest";
import {
  dispatchMessageEvent,
  oweMessageEvent,
  registerMessageFactDoor,
} from "./emit-message-event.js";

const tx = {} as Parameters<typeof oweMessageEvent>[0];
const args = {
  type: "message.sent" as const,
  userId: "u-1",
  channelId: "ch-1",
  messageId: "m-1",
  data: { authorType: "human" },
};

describe("oweMessageEvent", () => {
  it("owes through the registered door, which delivers it", async () => {
    const owe = vi.fn().mockResolvedValue({ id: "owed-1" });
    const dispatch = vi.fn();
    registerMessageFactDoor({ owe, dispatch });
    const owed = await oweMessageEvent(tx, args);
    expect(owed).toEqual({ id: "owed-1" });
    await dispatchMessageEvent(owed);
    expect(dispatch).toHaveBeenCalledWith(owed);
  });

  it("with no door: refuses, naming the registration", async () => {
    registerMessageFactDoor(null);
    await expect(oweMessageEvent(tx, args)).rejects.toThrow(
      /message\.sent.*registerMessageFactDoor/
    );
  });
});
