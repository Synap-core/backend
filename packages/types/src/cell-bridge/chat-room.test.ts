/**
 * The room's frame contract (37, `chat-room.ts`): the read mark (`chat.markRead`,
 * its messages and who may relay it), the room's Synap-only reads, and the
 * kinds the composer's menus name.
 */
import { describe, expect, it } from "vitest";
import {
  CELL_BRIDGE_LIVE_OP_NAMES,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_READ_OPS,
  CHAT_MENTIONABLE_KINDS,
  CHAT_MENTION_KINDS,
  CHAT_REFERENCE_KINDS,
  FRAME_CHAT_MARK_READ_OP,
  FRAME_CHAT_MESSAGE_TYPES,
  cellMayMarkRead,
  cellMaySendChat,
  declaresChatMarkRead,
  isCellBridgeSynapOnlyReadOp,
  parseDeclaredWrites,
  parseFrameChatMessage,
  parseFrameTurnMessage,
  parseHostChatMessage,
  pickBridgeParams,
} from "./index.js";

describe("the chat.markRead live op", () => {
  it("is a live op: declared only by a renderer bundle from Synap", () => {
    expect(FRAME_CHAT_MARK_READ_OP).toBe("chat.markRead");
    expect(CELL_BRIDGE_LIVE_OP_NAMES).toContain("chat.markRead");
    expect(parseDeclaredWrites([{ op: "chat.markRead" }]).ok).toBe(false);
    expect(
      parseDeclaredWrites([{ op: "chat.markRead" }], { liveOps: true })
    ).toEqual({ ok: true, value: [{ op: "chat.markRead" }] });
  });

  it("is relayed only for an installed row that declares it", () => {
    const row = { trustLevel: "installed", writes: [{ op: "chat.markRead" }] };
    expect(declaresChatMarkRead(row.writes)).toBe(true);
    expect(cellMayMarkRead(row)).toBe(true);
    // Demoted by another door: it never writes the person's state.
    expect(cellMayMarkRead({ ...row, trustLevel: "generated" })).toBe(false);
    // Declaring the send is not declaring the mark, and the other way round.
    const sends = { trustLevel: "installed", writes: [{ op: "chat.send" }] };
    expect(cellMayMarkRead(sends)).toBe(false);
    expect(cellMaySendChat(row)).toBe(false);
    for (const bad of [null, "x", { trustLevel: "installed" }, []])
      expect(cellMayMarkRead(bad)).toBe(false);
  });

  it("has its own prefix, never the turn's (an older host ends its turn relay on an unknown turn message)", () => {
    for (const t of FRAME_CHAT_MESSAGE_TYPES) {
      expect(t.startsWith("synap:chat:")).toBe(true);
      expect(parseFrameTurnMessage({ type: t, v: 1 })).toBeNull();
    }
  });
});

describe("what a frame sends (parseFrameChatMessage)", () => {
  it("is not a chat message: null (another protocol's)", () => {
    expect(parseFrameChatMessage({ type: "synap:turn:send" })).toBeNull();
    expect(parseFrameChatMessage({ type: "synap:query" })).toBeNull();
    expect(parseFrameChatMessage("synap:chat:read")).toBeNull();
    expect(parseFrameChatMessage(null)).toBeNull();
  });

  it("a read mark, and never a channel: the host's page names it", () => {
    expect(
      parseFrameChatMessage({
        type: "synap:chat:read",
        v: 1,
        channelId: "someone-else",
      })
    ).toEqual({ ok: true, message: { type: "synap:chat:read", v: 1 } });
  });

  it("a wrong version or an unknown chat message is a violation, never dropped", () => {
    expect(parseFrameChatMessage({ type: "synap:chat:read", v: 2 })).toEqual({
      ok: false,
      violation: expect.stringContaining("v: 1"),
    });
    expect(
      parseFrameChatMessage({ type: "synap:chat:read:done", v: 1 })
    ).toEqual({
      ok: false,
      violation: expect.stringContaining("not a message a frame sends"),
    });
  });
});

describe("what a host answers (parseHostChatMessage)", () => {
  it("says whether the mark ran", () => {
    for (const ok of [true, false])
      expect(
        parseHostChatMessage({ type: "synap:chat:read:done", v: 1, ok })
      ).toEqual({
        ok: true,
        message: { type: "synap:chat:read:done", v: 1, ok },
      });
  });

  it("refuses an answer that does not say ok", () => {
    expect(
      parseHostChatMessage({ type: "synap:chat:read:done", v: 1 })
    ).toMatchObject({ ok: false });
    expect(
      parseHostChatMessage({ type: "synap:chat:read", v: 1, ok: true })
    ).toMatchObject({ ok: false });
    expect(parseHostChatMessage({ type: "synap:turn:done" })).toBeNull();
  });
});

describe("the room's reads (frame contract 37)", () => {
  it("are Synap-only, like the channel's and its messages", () => {
    for (const op of [
      "chat.channel",
      "chat.messages",
      "chat.members",
      "chat.mentionables",
      "chat.search",
    ])
      expect(isCellBridgeSynapOnlyReadOp(op)).toBe(true);
  });

  it("are scoped by their one channel, never by the frame's project", () => {
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["chat.mentionables"]).toBe(
      "unaffected"
    );
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["chat.search"]).toBe("unaffected");
  });

  it("carry only their own params; kinds rides as one comma-separated list", () => {
    expect(
      pickBridgeParams("chat.mentionables", {
        channelId: "c1",
        query: "ana",
        kinds: ["human", "ai_agent", "human"],
        limit: 10,
        workspaceId: "w",
        projectId: "p",
      })
    ).toEqual({
      channelId: "c1",
      query: "ana",
      kinds: "human,ai_agent",
      limit: 10,
    });
    expect(
      pickBridgeParams("chat.search", {
        channelId: "c1",
        query: "deploy",
        limit: 5,
        cursor: "x",
      })
    ).toEqual({ channelId: "c1", query: "deploy", limit: 5 });
    expect(CELL_BRIDGE_READ_OPS["chat.channel"]).toContain("includePlace");
  });

  it("name the composer's two menus with the app's own kinds, once each", () => {
    expect([...CHAT_MENTION_KINDS, ...CHAT_REFERENCE_KINDS].sort()).toEqual(
      [...CHAT_MENTIONABLE_KINDS].sort()
    );
  });
});
