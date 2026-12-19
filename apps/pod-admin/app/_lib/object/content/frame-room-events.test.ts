/**
 * The host's live-room relay (frame contract 46, `frame-room-events.ts`),
 * driven through a fake socket with the pod's own payload shapes:
 *  - it joins the page's channel room on every connect;
 *  - it relays that channel's events and NEVER another channel's (the
 *    person's own room carries every channel they read);
 *  - an exact repeat (the same event through both rooms) goes once, a
 *    message change always goes;
 *  - a reconnect tells the frame `resync`; a stopped relay posts nothing.
 */
import { describe, expect, it, vi } from "vitest";
import type { FrameRoomEventMessage } from "@synap-core/types/cell-bridge";
import {
  ROOM_EVENT_REPEAT_MS,
  startFrameRoomEvents,
  type RoomEventsSocket,
} from "./frame-room-events";

const C = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const M = "33333333-3333-4333-8333-333333333333";
const A = "44444444-4444-4444-8444-444444444444";

const chatMessage = (channel: string, id = M) => ({
  threadId: channel,
  message: { id, threadId: channel, role: "user", content: "hi", userId: A },
});

function fakeSocket() {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const socket = {
    active: true,
    emitted: [] as unknown[][],
    on: vi.fn((event: string, fn: (...args: unknown[]) => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
    }),
    emit: vi.fn((...args: unknown[]) => {
      socket.emitted.push(args);
    }),
    connect: vi.fn(),
    disconnect: vi.fn(),
    /** The pod sends `event` to this socket. */
    fire(event: string, ...args: unknown[]) {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
  };
  return socket;
}

async function started(options: { now?: () => number } = {}) {
  const socket = fakeSocket();
  const posted: FrameRoomEventMessage[] = [];
  let auth: ((cb: (d: Record<string, unknown>) => void) => void) | null = null;
  const timers: { fn: () => void; ms: number }[] = [];
  const stop = startFrameRoomEvents({
    channelId: C,
    open: (a) => {
      auth = a;
      return socket as unknown as RoomEventsSocket;
    },
    askTicket: async () => ({
      userId: A,
      ticket: `synap_pt_${"t".repeat(43)}`,
    }),
    post: (m) => posted.push(m),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length;
    },
    clearTimer: () => {},
    random: () => 0.5,
    ...options,
  });
  await vi.waitFor(() => expect(socket.connect).toHaveBeenCalledTimes(1));
  return { socket, posted, stop, timers, auth: () => auth! };
}

describe("startFrameRoomEvents", () => {
  it("connects with a fresh presence ticket, and joins the page's channel room on every connect", async () => {
    const { socket, auth } = await started();
    const handed = await new Promise<Record<string, unknown>>((r) => auth()(r));
    expect(handed).toEqual({ userId: A, token: `synap_pt_${"t".repeat(43)}` });
    socket.fire("connect");
    expect(socket.emitted).toEqual([["join-room", `channel:${C}`]]);
    socket.fire("connect");
    expect(socket.emitted).toEqual([
      ["join-room", `channel:${C}`],
      ["join-room", `channel:${C}`],
    ]);
  });

  it("relays the page's channel and NEVER another channel's event", async () => {
    const { socket, posted } = await started();
    socket.fire("connect");
    // The person's own room carries every channel they read.
    socket.fire("chat:message", chatMessage(OTHER));
    socket.fire("teammate:answering", {
      channelId: OTHER,
      teammateId: A,
      triggerMessageId: M,
    });
    socket.fire("branch_decision", {
      threadId: OTHER,
      messageId: M,
      decision: { agentType: "researcher" },
    });
    expect(posted).toEqual([]);
    // CONTROL: the same events for the page's channel are relayed.
    socket.fire("chat:message", chatMessage(C));
    socket.fire("teammate:answering", {
      channelId: C,
      teammateId: A,
      triggerMessageId: M,
    });
    socket.fire("branch_decision", {
      threadId: C,
      messageId: M,
      decision: { agentType: "researcher" },
    });
    expect(posted.map((m) => [m.channelId, m.event.kind])).toEqual([
      [C, "message"],
      [C, "answering"],
      [C, "branch"],
    ]);
  });

  it("relays nothing it does not know (a stream chunk, the bell)", async () => {
    const { socket, posted } = await started();
    socket.fire("chat:stream", { threadId: C, chunk: "x" });
    socket.fire("notification:new", { channelId: C });
    expect(posted).toEqual([]);
    expect(socket.on.mock.calls.map((c) => c[0])).not.toContain("chat:stream");
  });

  it("relays an event heard through both rooms once; a message change every time", async () => {
    let t = 1_000;
    const { socket, posted } = await started({ now: () => t });
    socket.fire("chat:message", chatMessage(C));
    socket.fire("chat:message", chatMessage(C));
    expect(posted).toHaveLength(1);
    // A reaction added, then taken back: two facts.
    const change = { channelId: C, messageId: M, change: "reaction" };
    socket.fire("chat:message:changed", change);
    socket.fire("chat:message:changed", change);
    expect(posted.map((m) => m.event.kind)).toEqual([
      "message",
      "message-changed",
      "message-changed",
    ]);
    // Past the window the same payload is news again.
    t += ROOM_EVENT_REPEAT_MS;
    socket.fire("chat:message", chatMessage(C));
    expect(posted).toHaveLength(4);
  });

  it("tells the frame to read the room again after a reconnect, not on the first connect", async () => {
    const { socket, posted } = await started();
    socket.fire("connect");
    expect(posted).toEqual([]);
    socket.fire("disconnect", "transport close");
    socket.fire("connect");
    expect(posted).toEqual([
      {
        type: "synap:room-event",
        v: 1,
        channelId: C,
        event: { kind: "resync" },
      },
    ]);
  });

  it("connects again after the pod closed the socket", async () => {
    const { socket, timers } = await started();
    socket.fire("connect");
    socket.fire("disconnect", "io server disconnect");
    expect(timers).toHaveLength(1);
    timers[0]!.fn();
    expect(socket.connect).toHaveBeenCalledTimes(2);
  });

  it("asks with no ticket when the ticket door fails (the pod refuses that attempt)", async () => {
    const socket = fakeSocket();
    let auth: ((cb: (d: Record<string, unknown>) => void) => void) | null =
      null;
    startFrameRoomEvents({
      channelId: C,
      open: (a) => {
        auth = a;
        return socket as unknown as RoomEventsSocket;
      },
      askTicket: async () => {
        throw new Error("signed out");
      },
      post: () => {},
    });
    await vi.waitFor(() => expect(auth).not.toBe(null));
    expect(await new Promise((r) => auth!(r))).toEqual({});
  });

  it("posts nothing once stopped, and closes its socket", async () => {
    const { socket, posted, stop } = await started();
    stop();
    expect(socket.disconnect).toHaveBeenCalled();
    socket.fire("connect");
    socket.fire("chat:message", chatMessage(C));
    expect(posted).toEqual([]);
  });
});
