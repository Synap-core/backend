/**
 * `chat.send` (frame contract 34; a new conversation, 52): the turn messages a frame and its host
 * exchange, their parsers, and the reader of the pod's turn stream.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_LIVE_OP_NAMES,
  FRAME_CHAT_SEND_OP,
  FRAME_TURN_MAX_TEXT_CHARS,
  FRAME_TURN_MESSAGE_TYPES,
  FRAME_TURN_SEND_FIELDS,
  cellMaySendChat,
  createFrameTurnStreamReader,
  declaresChatSend,
  frameTurnFailureOfStatus,
  parseDeclaredWrites,
  parseFrameTurnMessage,
  parseHostTurnMessage,
} from "./index.js";

const KEY = "req-1";

describe("the chat.send live op", () => {
  it("is a live op: declared only by a renderer bundle from Synap", () => {
    expect(CELL_BRIDGE_LIVE_OP_NAMES).toContain(FRAME_CHAT_SEND_OP);
    expect(parseDeclaredWrites([{ op: "chat.send" }]).ok).toBe(false);
    expect(
      parseDeclaredWrites([{ op: "chat.send" }], { liveOps: true })
    ).toEqual({
      ok: true,
      value: [{ op: "chat.send" }],
    });
  });

  it("is relayed only for an installed row that declares it", () => {
    const row = { trustLevel: "installed", writes: [{ op: "chat.send" }] };
    expect(declaresChatSend(row.writes)).toBe(true);
    expect(cellMaySendChat(row)).toBe(true);
    // Another door wrote over it: demoted, it never sends as the person.
    expect(cellMaySendChat({ ...row, trustLevel: "user" })).toBe(false);
    expect(
      cellMaySendChat({ trustLevel: "installed", writes: [{ op: "act" }] })
    ).toBe(false);
    expect(cellMaySendChat(null)).toBe(false);
  });

  it("has five message types, all under synap:turn:", () => {
    expect(FRAME_TURN_MESSAGE_TYPES).toHaveLength(5);
    for (const t of FRAME_TURN_MESSAGE_TYPES)
      expect(t.startsWith("synap:turn:")).toBe(true);
  });
});

describe("what a frame sends (parseFrameTurnMessage)", () => {
  it("is not a turn message: null (another protocol's)", () => {
    expect(parseFrameTurnMessage({ type: "synap:query" })).toBeNull();
    expect(parseFrameTurnMessage("synap:turn:send")).toBeNull();
  });

  it("a send carries its key and its text; nothing else it carries is read", () => {
    const parsed = parseFrameTurnMessage({
      type: "synap:turn:send",
      v: 1,
      clientRequestId: KEY,
      text: "Hello",
      workspaceId: "another-space",
    });
    expect(parsed).toEqual({
      ok: true,
      message: {
        type: "synap:turn:send",
        v: 1,
        clientRequestId: KEY,
        text: "Hello",
      },
    });
  });

  it("a send may name a channel (one the host gave: the relay checks) or start a new conversation (contract 53)", () => {
    const send = {
      type: "synap:turn:send",
      v: 1,
      clientRequestId: KEY,
      text: "Hello",
    };
    expect(parseFrameTurnMessage({ ...send, channelId: "c-1" })).toEqual({
      ok: true,
      message: { ...send, channelId: "c-1" },
    });
    expect(parseFrameTurnMessage({ ...send, newConversation: true })).toEqual({
      ok: true,
      message: { ...send, newConversation: true },
    });
    expect(FRAME_TURN_SEND_FIELDS).toEqual([
      "clientRequestId",
      "text",
      "channelId",
      "newConversation",
    ]);
  });

  it("refuses a send that names a channel AND starts one, or names one badly", () => {
    const send = {
      type: "synap:turn:send",
      v: 1,
      clientRequestId: KEY,
      text: "Hello",
    };
    for (const bad of [
      { ...send, channelId: "c-1", newConversation: true },
      { ...send, channelId: "" },
      { ...send, channelId: 42 },
      { ...send, channelId: "c".repeat(65) },
      { ...send, newConversation: false },
      { ...send, newConversation: "yes" },
    ]) {
      expect(parseFrameTurnMessage(bad)?.ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses an empty send, a send too long, a wrong version and no key", () => {
    const send = {
      type: "synap:turn:send",
      v: 1,
      clientRequestId: KEY,
      text: "Hi",
    };
    for (const bad of [
      { ...send, text: "  " },
      { ...send, text: "x".repeat(FRAME_TURN_MAX_TEXT_CHARS + 1) },
      { ...send, v: 2 },
      { ...send, clientRequestId: "" },
      { ...send, clientRequestId: "k".repeat(200) },
      { type: "synap:turn:event", v: 1, clientRequestId: KEY },
    ]) {
      const parsed = parseFrameTurnMessage(bad);
      expect(parsed?.ok, JSON.stringify(bad).slice(0, 80)).toBe(false);
    }
    expect(
      parseFrameTurnMessage({
        ...send,
        text: "x".repeat(FRAME_TURN_MAX_TEXT_CHARS),
      })?.ok
    ).toBe(true);
  });

  it("a cancel names the send it stops", () => {
    expect(
      parseFrameTurnMessage({
        type: "synap:turn:cancel",
        v: 1,
        clientRequestId: KEY,
      })
    ).toEqual({
      ok: true,
      message: { type: "synap:turn:cancel", v: 1, clientRequestId: KEY },
    });
  });
});

describe("what a host sends (parseHostTurnMessage)", () => {
  const event = {
    type: "delta",
    seq: 2,
    turnId: "t1",
    channelId: "c1",
    content: "Hel",
  };

  it("an event carries the pod's turn event, unchanged", () => {
    expect(
      parseHostTurnMessage({
        type: "synap:turn:event",
        v: 1,
        clientRequestId: KEY,
        event,
      })
    ).toEqual({
      ok: true,
      message: { type: "synap:turn:event", v: 1, clientRequestId: KEY, event },
    });
  });

  it("refuses an event of no known kind, a failure of no known reason", () => {
    expect(
      parseHostTurnMessage({
        type: "synap:turn:event",
        v: 1,
        clientRequestId: KEY,
        event: { ...event, type: "nope" },
      })?.ok
    ).toBe(false);
    expect(
      parseHostTurnMessage({
        type: "synap:turn:failed",
        v: 1,
        clientRequestId: KEY,
        reason: "why-not",
      })?.ok
    ).toBe(false);
  });

  it("a failure says why, with the pod's words when it gave them", () => {
    expect(
      parseHostTurnMessage({
        type: "synap:turn:failed",
        v: 1,
        clientRequestId: KEY,
        reason: "no-access",
        message: "Not a member",
      })
    ).toEqual({
      ok: true,
      message: {
        type: "synap:turn:failed",
        v: 1,
        clientRequestId: KEY,
        reason: "no-access",
        message: "Not a member",
      },
    });
  });
});

describe("the HTTP status of the turn door, as a failure", () => {
  it.each([
    [401, "no-access"],
    [403, "no-access"],
    [404, "no-access"],
    [400, "refused"],
    [413, "refused"],
    [409, "busy"],
    [429, "busy"],
    [500, "network"],
    [502, "network"],
  ] as const)("%i is %s", (status, reason) => {
    expect(frameTurnFailureOfStatus(status)).toBe(reason);
  });
});

describe("the pod's turn stream (createFrameTurnStreamReader)", () => {
  // As `encodeAiSdkUiMessageStreamFrame` writes it.
  const frame = (data: Record<string, unknown>) =>
    `data: ${JSON.stringify({ type: "text-delta", id: "a", delta: "x" })}\n\n` +
    `data: ${JSON.stringify({ type: "data-synap-turn", id: "e", data })}\n\n`;
  const start = { type: "start", seq: 0, turnId: "t1", channelId: "c1" };
  const delta = {
    type: "delta",
    seq: 1,
    turnId: "t1",
    channelId: "c1",
    content: "Hi",
  };
  const complete = { type: "complete", seq: 2, turnId: "t1", channelId: "c1" };

  it("keeps only the turn events, in order", () => {
    const reader = createFrameTurnStreamReader();
    const all = [
      ...reader.push(frame(start) + frame(delta)),
      ...reader.push(frame(complete) + "data: [DONE]\n\n"),
      ...reader.finish(),
    ];
    expect(all).toEqual([start, delta, complete]);
  });

  it("reads a part cut anywhere across chunks", () => {
    const text = frame(start) + frame(delta);
    const reader = createFrameTurnStreamReader();
    const out = [];
    for (let i = 0; i < text.length; i += 7)
      out.push(...reader.push(text.slice(i, i + 7)));
    out.push(...reader.finish());
    expect(out).toEqual([start, delta]);
  });

  it("skips a malformed line instead of failing the stream", () => {
    const reader = createFrameTurnStreamReader();
    expect(reader.push("data: {not json\n\n" + frame(start))).toEqual([start]);
  });
});
