/**
 * The room's doors through a frame (frame contract 50, `room-doors.ts`):
 * the lean answers, the room's actions and the attachment's rule.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the `/` menu keeps each source's own fields and names a failed source
 *    (rules out "a failed source reads as nothing to launch");
 *  - a tool's oversized schema is null, never cut JSON;
 *  - an answer that is not its list throws (rules out "garbage reads empty");
 *  - who I am never carries an email; no id throws;
 *  - an SVG is never handed over as image bytes;
 *  - `files.image`'s answer cap holds the largest image it may hand over;
 *  - every room action is a row of the one table with its own input rule,
 *    sent with the room's constant fingerprint;
 *  - an applied act carries the id it made only when it made one;
 *  - an attachment's bytes must be base64 within the pod's upload cap.
 */
import { describe, expect, it } from "vitest";
import {
  BLOCK_ACTIONS,
  ROOM_ACTION_SLUGS,
  ROOM_ACT_FINGERPRINT,
  blockActionAnswer,
  pickBlockActionInput,
  roomActPayload,
} from "../actions/index.js";
import { FILE_BUFFERED_MAX_BYTES } from "../capability-media/index.js";
import { cellBridgeAnswerCap } from "./host.js";
import {
  CHAT_SLASHABLE_SCHEMA_MAX_CHARS,
  FILE_IMAGE_FRAME_MAX_BYTES,
  chatSlashablesAnswer,
  isFrameImageMimeType,
  usersMeAnswer,
} from "./room-doors.js";
import {
  CELL_BRIDGE_MAX_ATTACH_BASE64_CHARS,
  CELL_BRIDGE_MAX_ATTACH_BYTES,
  pickBridgeWritePayload,
} from "./write-ops.js";

const ID = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";

const SOURCES = {
  commands: {
    commands: [
      {
        id: "c1",
        title: "Summarise",
        promptTemplate: "Summarise {{topic}} for me, please, in detail",
        derivedInputs: [{ name: "topic", label: "Topic", type: "text" }],
        permissions: { secret: true },
      },
    ],
  },
  playbooks: {
    playbooks: [
      {
        id: "p1",
        name: "Ship a change",
        description: "From branch to merge",
        params: [{ name: "repo", label: "Repo", type: "text", required: true }],
        stages: [{ key: "a" }],
      },
    ],
    nextCursor: null,
  },
  skills: {
    skills: [{ id: "s1", name: "Tone", description: null, body: "secret" }],
  },
  tools: [
    {
      id: "t1",
      name: "Fetch",
      description: "Reads a page",
      inputSchema: { type: "object", properties: { url: { type: "string" } } },
      authBinding: { token: "secret" },
    },
  ],
};

describe("the / menu in one read (chat.slashables)", () => {
  it("keeps each source's own fields, nothing else", () => {
    const a = chatSlashablesAnswer(SOURCES);
    expect(a.unavailable).toEqual([]);
    expect(a.commands).toEqual([
      {
        id: "c1",
        title: "Summarise",
        derivedInputs: [
          {
            name: "topic",
            label: "Topic",
            type: "text",
            options: [],
            default: null,
          },
        ],
      },
    ]);
    expect(a.playbooks).toHaveLength(1);
    expect(a.playbooks[0]).toMatchObject({
      id: "p1",
      name: "Ship a change",
      description: "From branch to merge",
    });
    expect(a.playbooks[0]!.params.length).toBe(1);
    expect(a.skills).toEqual([{ id: "s1", name: "Tone", description: null }]);
    expect(a.tools).toEqual([
      {
        id: "t1",
        name: "Fetch",
        description: "Reads a page",
        inputSchema: {
          type: "object",
          properties: { url: { type: "string" } },
        },
      },
    ]);
    expect(JSON.stringify(a)).not.toContain("secret");
  });

  it("names a failed source instead of reading it as empty", () => {
    const a = chatSlashablesAnswer({ ...SOURCES, skills: { failed: true } });
    expect(a.unavailable).toEqual(["skills"]);
    expect(a.skills).toEqual([]);
    expect(a.commands).toHaveLength(1);
  });

  it("a tool schema past the cap is null, never cut", () => {
    const big = {
      type: "object",
      description: "x".repeat(CHAT_SLASHABLE_SCHEMA_MAX_CHARS),
    };
    const a = chatSlashablesAnswer({
      ...SOURCES,
      tools: [{ id: "t2", name: "Big", inputSchema: big }],
    });
    expect(a.tools[0]!.inputSchema).toBeNull();
  });

  it("an answer that is not its list throws", () => {
    expect(() =>
      chatSlashablesAnswer({ ...SOURCES, skills: { nope: 1 } })
    ).toThrow();
  });

  it("holds each source to the limit", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      id: `t${i}`,
      name: "T",
    }));
    expect(
      chatSlashablesAnswer({ ...SOURCES, tools: many }, 2).tools
    ).toHaveLength(2);
  });
});

describe("who I am (users.me)", () => {
  it("never carries the email; an answer with no id throws", () => {
    const me = usersMeAnswer({
      id: ID,
      email: "me@example.test",
      name: "Ana",
      avatarUrl: null,
      timezone: "Europe/Paris",
      locale: "fr",
    });
    expect(me).toEqual({
      id: ID,
      name: "Ana",
      avatarUrl: null,
      locale: "fr",
      timezone: "Europe/Paris",
    });
    expect(() => usersMeAnswer({ email: "x" })).toThrow();
  });
});

describe("one stored image (files.image)", () => {
  it("hands over raster images only, never an SVG", () => {
    expect(isFrameImageMimeType("image/png")).toBe(true);
    expect(isFrameImageMimeType("IMAGE/JPEG; q=1")).toBe(true);
    expect(isFrameImageMimeType("image/svg+xml")).toBe(false);
    expect(isFrameImageMimeType("text/html")).toBe(false);
    expect(isFrameImageMimeType(null)).toBe(false);
  });

  it("its answer cap holds the largest image it may hand over", () => {
    const base64 = Math.ceil(FILE_IMAGE_FRAME_MAX_BYTES / 3) * 4;
    expect(cellBridgeAnswerCap("files.image")).toBeGreaterThan(base64);
    expect(cellBridgeAnswerCap("entities.get")).toBeLessThan(base64);
  });
});

describe("the room's actions (act)", () => {
  it("each is a row of the one table, with its door", () => {
    const doors = Object.fromEntries(
      ROOM_ACTION_SLUGS.map((a) => [a, BLOCK_ACTIONS[a].door])
    );
    expect(doors).toEqual({
      "react-to-message": "chat.toggleReaction",
      "pin-message": "chat.setMessagePinned",
      "unpin-message": "chat.setMessagePinned",
      "edit-message": "chat.updateMessage",
      "delete-message": "chat.deleteMessage",
      "start-thread": "chat.createChannel",
      "answer-route-choice": "chat.answerRouteChoice",
      "settle-relayed-answer": "focusSessions.answerOutput",
      "trigger-automation": "automations.trigger",
      "add-room-member": "chat.addRoomMember",
      "remove-room-member": "chat.removeRoomMember",
      "bind-room": "chat.updateChannel",
    });
    expect(BLOCK_ACTIONS["delete-message"]).toMatchObject({
      confirm: true,
      destructive: true,
    });
    // A message's `run://` button starts work: it asks first.
    expect(BLOCK_ACTIONS["trigger-automation"]).toMatchObject({
      confirm: true,
      destructive: false,
    });
  });

  it("checks each input by its own rule", () => {
    expect(pickBlockActionInput("react-to-message", { emoji: "👍" })).toEqual({
      ok: true,
      action: "react-to-message",
      input: { emoji: "👍" },
    });
    expect(pickBlockActionInput("react-to-message", {}).ok).toBe(false);
    expect(pickBlockActionInput("edit-message", { content: "" }).ok).toBe(
      false
    );
    expect(
      pickBlockActionInput("edit-message", { content: "x".repeat(4001) }).ok
    ).toBe(false);
    expect(
      pickBlockActionInput("start-thread", { messageId: "not-an-id" }).ok
    ).toBe(false);
    expect(
      pickBlockActionInput("start-thread", { messageId: ID, title: "T" })
    ).toEqual({
      ok: true,
      action: "start-thread",
      input: { messageId: ID, title: "T" },
    });
    expect(
      pickBlockActionInput("answer-route-choice", {
        choiceMessageId: ID,
        agentUserId: ID2,
        extra: 1,
      })
    ).toEqual({
      ok: true,
      action: "answer-route-choice",
      input: { choiceMessageId: ID, agentUserId: ID2 },
    });
    expect(
      pickBlockActionInput("settle-relayed-answer", { slot: "go" }).ok
    ).toBe(false);
    expect(pickBlockActionInput("trigger-automation", {})).toEqual({
      ok: true,
      action: "trigger-automation",
      input: {},
    });
  });

  it("are sent with the room's constant fingerprint", () => {
    expect(roomActPayload("pin-message", ID)).toEqual({
      action: "pin-message",
      subjectId: ID,
      input: {},
      fingerprint: ROOM_ACT_FINGERPRINT,
    });
  });

  it("an applied act carries the id it made only when it made one", () => {
    expect(blockActionAnswer("applied", { id: ID })).toEqual({
      status: "approved",
      data: { result: "applied", id: ID },
    });
    expect(blockActionAnswer("applied")).toEqual({
      status: "approved",
      data: { result: "applied" },
    });
  });
});

describe("a file attached in a room (attach_file)", () => {
  it("its cap is the pod's buffered upload cap", () => {
    expect(CELL_BRIDGE_MAX_ATTACH_BYTES).toBe(FILE_BUFFERED_MAX_BYTES);
  });

  it("takes a name, a type and base64 bytes within the cap, nothing else", () => {
    expect(
      pickBridgeWritePayload("attach_file", {
        fileName: "a.png",
        mimeType: "image/png",
        data: "iVBORw0KGgo=",
        workspaceId: ID,
      })
    ).toEqual({
      ok: true,
      payload: {
        fileName: "a.png",
        mimeType: "image/png",
        data: "iVBORw0KGgo=",
      },
    });
    for (const data of ["", "not base64!", "abc", 12]) {
      expect(
        pickBridgeWritePayload("attach_file", {
          fileName: "a.png",
          mimeType: "image/png",
          data,
        }).ok
      ).toBe(false);
    }
    expect(
      pickBridgeWritePayload("attach_file", {
        fileName: "a.png",
        mimeType: "image/png",
        data: "A".repeat(CELL_BRIDGE_MAX_ATTACH_BASE64_CHARS + 4),
      }).ok
    ).toBe(false);
  });
});
