/**
 * The live room in a frame (contract 46, `room-events.ts`): which pod events
 * a host relays, the ONE builder of the relayed message, and the frame's
 * parser. The rule that matters most: an event of ANOTHER channel (the
 * person's own room carries every channel they read) is never relayed.
 */
import { describe, expect, it } from "vitest";
import {
  FRAME_ROOM_EVENT_KINDS,
  FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS,
  FRAME_ROOM_EVENT_TYPE,
  FRAME_ROOM_SOCKET_EVENT_NAMES,
  frameRoomEventChannelOf,
  frameRoomEventOf,
  frameRoomResync,
  parseFrameRoomEventMessage,
  parseHostChatMessage,
  parseHostRoomMessage,
  parseHostTurnMessage,
} from "./index.js";

const C = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const M = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";

/** The payloads as the pod emits them today (send-message.ts, post-message.ts). */
const podPayloads = (channel: string) => ({
  "chat:message": {
    threadId: channel,
    message: {
      id: M,
      threadId: channel,
      role: "assistant",
      content: "Done.",
      userId: A,
      timestamp: "2026-12-18T12:00:00.000Z",
      metadata: { agentType: "orchestrator" },
    },
  },
  "chat:message:changed": { channelId: channel, messageId: M, change: "pin" },
  "teammate:answering": {
    channelId: channel,
    teammateId: A,
    routedSource: "mention",
    triggerMessageId: M,
  },
  branch_decision: {
    threadId: channel,
    messageId: M,
    decision: { agentType: "researcher", reason: "needs sources" },
  },
  route_to_channel: {
    threadId: channel,
    messageId: M,
    routing: { channelId: OTHER, reason: "project room" },
  },
});

describe("the relayed pod events", () => {
  it("are the five conversation events, each with its kind; resync is the host's own", () => {
    expect(FRAME_ROOM_SOCKET_EVENT_NAMES).toEqual([
      "chat:message",
      "chat:message:changed",
      "teammate:answering",
      "branch_decision",
      "route_to_channel",
    ]);
    expect(FRAME_ROOM_EVENT_KINDS).toEqual([
      "message",
      "message-changed",
      "answering",
      "branch",
      "route",
      "resync",
    ]);
    expect(FRAME_ROOM_EVENT_TYPE).toBe("synap:room-event");
  });
});

describe("frameRoomEventOf (the host's one builder)", () => {
  it("relays each event of the page's channel, as its kind", () => {
    const p = podPayloads(C);
    expect(frameRoomEventOf("chat:message", p["chat:message"], C)).toEqual({
      type: "synap:room-event",
      v: 1,
      channelId: C,
      event: {
        kind: "message",
        messageId: M,
        message: p["chat:message"].message,
      },
    });
    expect(
      frameRoomEventOf("chat:message:changed", p["chat:message:changed"], C)
        ?.event
    ).toEqual({ kind: "message-changed", messageId: M, change: "pin" });
    expect(
      frameRoomEventOf("teammate:answering", p["teammate:answering"], C)?.event
    ).toEqual({ kind: "answering", teammateId: A, triggerMessageId: M });
    expect(
      frameRoomEventOf("branch_decision", p.branch_decision, C)?.event
    ).toEqual({
      kind: "branch",
      messageId: M,
      decision: p.branch_decision.decision,
    });
    expect(
      frameRoomEventOf("route_to_channel", p.route_to_channel, C)?.event
    ).toEqual({
      kind: "route",
      messageId: M,
      routing: p.route_to_channel.routing,
    });
  });

  it("NEVER relays an event of another channel, whichever event it is", () => {
    const other = podPayloads(OTHER);
    for (const name of FRAME_ROOM_SOCKET_EVENT_NAMES) {
      // CONTROL: the same payload for the page's own channel is relayed.
      expect(frameRoomEventOf(name, podPayloads(C)[name], C), name).not.toBe(
        null
      );
      expect(frameRoomEventOf(name, other[name], C), name).toBe(null);
    }
  });

  it("never relays an event that names no channel, or two that differ", () => {
    const { threadId: _t, ...noChannel } = podPayloads(C)["chat:message"];
    const bare = { ...noChannel, message: { ...noChannel.message } };
    delete (bare.message as { threadId?: string }).threadId;
    expect(frameRoomEventOf("chat:message", bare, C)).toBe(null);
    // The envelope says this room, its message says another: not provable.
    const mixed = {
      threadId: C,
      message: { ...podPayloads(C)["chat:message"].message, threadId: OTHER },
    };
    expect(frameRoomEventOf("chat:message", mixed, C)).toBe(null);
    expect(frameRoomEventChannelOf({ channelId: C, threadId: OTHER })).toBe(
      null
    );
    expect(frameRoomEventChannelOf({ channelId: C, threadId: C })).toBe(C);
    expect(frameRoomEventChannelOf(null)).toBe(null);
  });

  it("relays nothing else the socket hears (a stream chunk, a step, the bell)", () => {
    for (const name of [
      "chat:stream",
      "ai:step",
      "notification:new",
      "focus_session:updated",
      "toString",
      "__proto__",
    ]) {
      expect(frameRoomEventOf(name, { channelId: C }, C), name).toBe(null);
    }
  });

  it("refuses a payload that breaks its kind's shape", () => {
    expect(frameRoomEventOf("chat:message", { threadId: C }, C)).toBe(null);
    expect(
      frameRoomEventOf(
        "chat:message:changed",
        { channelId: C, messageId: M, change: "renamed" },
        C
      )
    ).toBe(null);
    expect(frameRoomEventOf("teammate:answering", { channelId: C }, C)).toBe(
      null
    );
    expect(
      frameRoomEventOf("branch_decision", { threadId: C, messageId: M }, C)
    ).toBe(null);
  });

  it("sends a message over the cap without its row, and drops a branch over it", () => {
    const big = "x".repeat(FRAME_ROOM_EVENT_MAX_PAYLOAD_CHARS);
    const p = podPayloads(C);
    const message = frameRoomEventOf(
      "chat:message",
      {
        ...p["chat:message"],
        message: { ...p["chat:message"].message, content: big },
      },
      C
    );
    expect(message?.event).toEqual({ kind: "message", messageId: M });
    expect(
      frameRoomEventOf(
        "branch_decision",
        { ...p.branch_decision, decision: { reason: big } },
        C
      )
    ).toBe(null);
  });

  it("makes plain JSON of what the socket handed it (a Date becomes its string)", () => {
    const at = new Date("2026-12-18T12:00:00.000Z");
    const relayed = frameRoomEventOf(
      "chat:message",
      { threadId: C, message: { id: M, threadId: C, timestamp: at } },
      C
    );
    expect(relayed?.event).toEqual({
      kind: "message",
      messageId: M,
      message: { id: M, threadId: C, timestamp: "2026-12-18T12:00:00.000Z" },
    });
  });
});

describe("parseFrameRoomEventMessage (the frame's side)", () => {
  it("reads back every message the host builds, and the resync", () => {
    const p = podPayloads(C);
    for (const name of FRAME_ROOM_SOCKET_EVENT_NAMES) {
      const built = frameRoomEventOf(name, p[name], C)!;
      expect(parseFrameRoomEventMessage(built), name).toEqual({
        ok: true,
        message: built,
      });
    }
    expect(parseFrameRoomEventMessage(frameRoomResync(C))).toEqual({
      ok: true,
      message: {
        type: "synap:room-event",
        v: 1,
        channelId: C,
        event: { kind: "resync" },
      },
    });
  });

  it("is not ours for any other message", () => {
    expect(parseFrameRoomEventMessage({ type: "synap:room:update" })).toBe(
      null
    );
    expect(parseFrameRoomEventMessage({ type: "synap:turn:event" })).toBe(null);
    expect(parseFrameRoomEventMessage("synap:room-event")).toBe(null);
  });

  it("is a violation when it breaks the contract", () => {
    const ok = frameRoomResync(C);
    const bad = [
      { ...ok, v: 2 },
      { ...ok, channelId: "" },
      { ...ok, event: { kind: "teleport" } },
      { ...ok, event: { kind: "message" } },
      {
        ...ok,
        event: { kind: "message", messageId: M, message: { id: OTHER } },
      },
      { ...ok, event: { kind: "message-changed", messageId: M, change: "x" } },
      { ...ok, event: { kind: "answering", teammateId: A } },
      { ...ok, event: { kind: "branch", messageId: M, decision: "yes" } },
      {
        ...ok,
        event: { kind: "route", messageId: null, routing: { n: Infinity } },
      },
    ];
    for (const message of bad) {
      expect(
        parseFrameRoomEventMessage(message),
        JSON.stringify(message)
      ).toMatchObject({ ok: false });
    }
  });

  it("keeps only the contract's fields", () => {
    const parsed = parseFrameRoomEventMessage({
      ...frameRoomResync(C),
      token: "secret",
      event: { kind: "resync", extra: 1 },
    });
    expect(parsed).toEqual({ ok: true, message: frameRoomResync(C) });
  });

  it("an older frame's parsers do not take it for theirs (it is not a room, chat or turn message)", () => {
    const msg = frameRoomResync(C);
    expect(parseHostRoomMessage(msg)).toBe(null);
    expect(parseHostChatMessage(msg)).toBe(null);
    expect(parseHostTurnMessage(msg)).toBe(null);
  });
});
