/**
 * The pod's half of the live room in a frame (frame contract 46): what the
 * pod emits is what pod admin's relay (`frameRoomEventOf`) takes, end to end.
 *  - every pod event the relay listens to is one the pod emits (a name the
 *    relay waits for and nobody sends would leave the room dead in silence);
 *  - `chat:message:changed` as the pod builds it becomes the relay's
 *    `message-changed` for its channel, and nothing for another channel;
 *  - each of the four doors that change a message emits it, with its change.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  FRAME_ROOM_MESSAGE_CHANGES,
  FRAME_ROOM_SOCKET_EVENT_NAMES,
  frameRoomEventOf,
} from "@synap-core/types/cell-bridge";

// The broadcast door posts to the realtime bridge: not here.
vi.mock("./chat-realtime-broadcast.js", () => ({ emitChatEvent: vi.fn() }));

import { SERVER_CONVERSATION_EVENTS } from "../realtime/socket-events.js";
import {
  chatMessageChangedBroadcast,
  podMessageChangedBroadcast,
} from "./chat-message-changed.js";

const C = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const M = "33333333-3333-4333-8333-333333333333";

describe("the live room's pod events", () => {
  it("every event pod admin relays is one the pod emits", () => {
    const emitted = new Set<string>(Object.values(SERVER_CONVERSATION_EVENTS));
    expect(FRAME_ROOM_SOCKET_EVENT_NAMES.length).toBe(5);
    for (const name of FRAME_ROOM_SOCKET_EVENT_NAMES) {
      expect(emitted.has(name), name).toBe(true);
    }
  });

  it("a message change, as the pod sends it, is the relay's message-changed for its channel only", () => {
    for (const change of FRAME_ROOM_MESSAGE_CHANGES) {
      const sent = chatMessageChangedBroadcast({
        channelId: C,
        messageId: M,
        change,
        userId: "u1",
      });
      // The channel rides the payload (the door's reader check), never the
      // explicit channelId.
      expect(sent).not.toHaveProperty("channelId");
      expect(frameRoomEventOf(sent.event, sent.data, C)?.event).toEqual({
        kind: "message-changed",
        messageId: M,
        change,
      });
      expect(frameRoomEventOf(sent.event, sent.data, OTHER)).toBe(null);
    }
  });

  it("a change the pod wrote names its channel explicitly (no actor) and is the same relay event", () => {
    const sent = podMessageChangedBroadcast({
      channelId: C,
      messageId: M,
      change: "edited",
    });
    expect(sent.channelId).toBe(C);
    expect(sent.userId).toBeUndefined();
    expect(frameRoomEventOf(sent.event, sent.data, C)?.event).toEqual({
      kind: "message-changed",
      messageId: M,
      change: "edited",
    });
    expect(frameRoomEventOf(sent.event, sent.data, OTHER)).toBe(null);
  });
});

describe("the doors that change a message say so", () => {
  const src = readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "..",
      "routers",
      "channels",
      "messaging.ts"
    ),
    "utf8"
  );
  /** The body of one procedure: from its name to the next procedure's. */
  const body = (name: string, next: string) => {
    const start = src.indexOf(`  ${name}: protectedProcedure`);
    const end = src.indexOf(`  ${next}: protectedProcedure`, start + 1);
    expect(start, name).toBeGreaterThan(-1);
    expect(end, next).toBeGreaterThan(start);
    return src.slice(start, end);
  };
  const DOORS = [
    ["updateMessage", "deleteMessage", "edited"],
    ["deleteMessage", "listPinnedMessages", "deleted"],
    ["setMessagePinned", "toggleReaction", "pin"],
    ["toggleReaction", "getChannelReactions", "reaction"],
  ] as const;

  it("each emits chat:message:changed with its change", () => {
    // Non-vacuity: the four doors are all the changes the contract names.
    expect(DOORS.map((d) => d[2]).sort()).toEqual(
      [...FRAME_ROOM_MESSAGE_CHANGES].sort()
    );
    for (const [name, next, change] of DOORS) {
      const b = body(name, next);
      expect(b, name).toMatch(
        new RegExp(`emitChatMessageChanged\\(\\{[^}]*change: "${change}"`)
      );
    }
  });
});

describe("the writes that change a message without a person's edit say so (lane S)", () => {
  const read = (...parts: string[]) =>
    readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), ...parts),
      "utf8"
    );
  /** The body of one function: from its declaration to the next top-level `}`. */
  const fn = (src: string, decl: string) => {
    const start = src.indexOf(decl);
    expect(start, decl).toBeGreaterThan(-1);
    return src.slice(start, src.indexOf("\n}\n", start));
  };

  it("the route choice, answered or opened again, tells the room", () => {
    const b = fn(
      read("..", "services", "agent-dispatch", "route-room.ts"),
      "export async function answerRoomChoice("
    );
    expect(b.match(/emitPodMessageChanged\(\{/g)?.length).toBe(2);
  });

  it("a question re-pointed at its open card tells the room", () => {
    const src = read(
      "..",
      "services",
      "focus-sessions",
      "room-question-slot.ts"
    );
    expect(src).toMatch(/emitPodMessageChanged\(\{[^}]*change: "edited"/);
  });

  it("each stamp on a room question tells the room, after its commit", () => {
    const src = read("..", "services", "focus-sessions", "session-answer.ts");
    for (const decl of [
      "export async function claimQuestionAnswered(",
      "async function stampOpenQuestion(",
      "async function dropRelayedQuestionStamp(",
    ]) {
      expect(fn(src, decl), decl).toContain("roomStamped(");
    }
    // A stamp written in a transaction is told once it is committed.
    for (const decl of [
      "async function withdrawRelayedQuestion(",
      "export async function correctRelayedAnswer(",
    ]) {
      const b = fn(src, decl);
      expect(b, decl).toMatch(/tx,\s*stamps/);
      expect(b, decl).toContain("tellRoomStamps(stamps)");
    }
  });
});
