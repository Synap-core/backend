/**
 * The room's writes through pod admin's frame host (frame contract 50): each
 * room action (`act`) reaches the ONE door the browser's room calls, as the
 * person, and an attachment (`attach_file`) reaches the pod's upload door in
 * the page's space. What the door answered is what the frame reads.
 *
 * Rows, each ruling out a wrong outcome:
 *  - each action calls its door with the subject as the message, channel,
 *    session or automation it names (rules out "the frame re-targets a
 *    door", "pin and unpin are one toggle that can drift");
 *  - a door's refusal is the person's result (rules out "a refused edit of
 *    someone else's message reads applied");
 *  - a thread and a run answer the id they made, a thread made in the
 *    page's space (rules out "the frame opens nothing after Start thread");
 *  - a route choice answered meanwhile is stale, never applied;
 *  - a run sent for review is proposed with its request;
 *  - a bad verdict or a bad input sends nothing;
 *  - an attachment needs a space; it is uploaded as the bytes it carried
 *    and answered as the room's send reads it; a refused upload is denied.
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import {
  ATTACH_NEEDS_SPACE,
  ROUTE_CHOICE_MOVED_ON,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const MSG = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";
const AGENT = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const AUTOMATION = "55555555-5555-4555-8555-555555555555";
const NEW = "66666666-6666-4666-8666-666666666666";

function recording(answer: unknown | (() => never)) {
  const calls: Array<[string, unknown, unknown]> = [];
  const door = (name: string) => async (input: unknown, options?: unknown) => {
    calls.push([name, input, options]);
    if (typeof answer === "function") return (answer as () => never)();
    return answer;
  };
  const client = {
    chat: {
      toggleReaction: { mutate: door("chat.toggleReaction") },
      setMessagePinned: { mutate: door("chat.setMessagePinned") },
      updateMessage: { mutate: door("chat.updateMessage") },
      deleteMessage: { mutate: door("chat.deleteMessage") },
      createChannel: { mutate: door("chat.createChannel") },
      addRoomMember: { mutate: door("chat.addRoomMember") },
      removeRoomMember: { mutate: door("chat.removeRoomMember") },
      updateChannel: { mutate: door("chat.updateChannel") },
      answerRouteChoice: { mutate: door("chat.answerRouteChoice") },
    },
    proposals: { reject: { mutate: door("proposals.reject") } },
    focusSessions: {
      answerOutput: { mutate: door("focusSessions.answerOutput") },
      attestOutput: { mutate: door("focusSessions.attestOutput") },
    },
    automations: { trigger: { mutate: door("automations.trigger") } },
  } as unknown as BridgeClient;
  return { client, calls };
}

const req = (
  op: CellFrameWriteRequest["op"],
  payload: Record<string, unknown>,
  workspaceId: string | null = "ws-1"
) =>
  ({
    op,
    payload,
    viewContext: { typeKey: "cell:synap-renderers:room" },
    source: "user" as const,
    lens: { workspaceId },
  }) as CellFrameWriteRequest;

const act = (
  action: string,
  subjectId: string,
  input: Record<string, unknown> = {},
  workspaceId: string | null = "ws-1"
) => req("act", { action, subjectId, input, fingerprint: "room" }, workspaceId);

const APPLIED = { status: "approved", data: { result: "applied" } };

describe("the room's actions reach the door the browser's room calls", () => {
  it("each action calls its own door, the subject as it names it", async () => {
    const cases: Array<[CellFrameWriteRequest, string, unknown]> = [
      [
        act("react-to-message", MSG, { emoji: "👍" }),
        "chat.toggleReaction",
        { messageId: MSG, emoji: "👍" },
      ],
      [
        act("pin-message", MSG),
        "chat.setMessagePinned",
        { messageId: MSG, pinned: true },
      ],
      [
        act("unpin-message", MSG),
        "chat.setMessagePinned",
        { messageId: MSG, pinned: false },
      ],
      [
        act("edit-message", MSG, { content: "Better words" }),
        "chat.updateMessage",
        { messageId: MSG, content: "Better words" },
      ],
      [act("delete-message", MSG), "chat.deleteMessage", { messageId: MSG }],
      [
        act("settle-relayed-answer", SESSION, {
          slot: "go",
          verdict: "confirm",
        }),
        "focusSessions.answerOutput",
        { sessionId: SESSION, expectedLabel: "go", confirmRelayed: true },
      ],
      [
        act("settle-relayed-answer", SESSION, {
          slot: "go",
          verdict: "reject",
        }),
        "focusSessions.answerOutput",
        { sessionId: SESSION, expectedLabel: "go", rejectRelayed: true },
      ],
    ];
    cases.push(
      [
        act("add-room-member", ROOM, { userId: AGENT }),
        "chat.addRoomMember",
        { channelId: ROOM, userId: AGENT },
      ],
      [
        act("remove-room-member", ROOM, { userId: AGENT }),
        "chat.removeRoomMember",
        { channelId: ROOM, userId: AGENT },
      ],
      [
        act("bind-room", ROOM, { entityId: NEW }),
        "chat.updateChannel",
        {
          channelId: ROOM,
          contextObjectType: "entity",
          contextObjectId: NEW,
        },
      ],
      [
        req("act", {
          action: "reject-proposal",
          subjectId: NEW,
          input: { reason: "Not now", reasonCode: "duplicate" },
          fingerprint: "2",
        }),
        "proposals.reject",
        {
          proposalId: NEW,
          expectedRevision: 2,
          reason: "Not now",
          reasonCode: "duplicate",
        },
      ]
    );
    cases.push([
      req("act", {
        action: "attest-ask",
        subjectId: SESSION,
        input: { slot: "pay" },
        fingerprint: "fp-act",
      }),
      "focusSessions.attestOutput",
      { sessionId: SESSION, expectedLabel: "pay", askFingerprint: "fp-act" },
    ]);
    for (const [request, door, input] of cases) {
      const { client, calls } = recording({ ok: true });
      const result = await writeForFrame(client, request);
      expect(calls, door).toEqual([[door, input, undefined]]);
      expect(result, door).toEqual(APPLIED);
    }
  });

  it("a door's refusal is the person's result, never applied", async () => {
    const { client } = recording(() => {
      throw Object.assign(new Error("You can only edit your own messages"), {
        data: { code: "FORBIDDEN" },
      });
    });
    const result = await writeForFrame(
      client,
      act("edit-message", MSG, { content: "x" })
    );
    expect(result).toMatchObject({
      status: "denied",
      data: { result: "denied" },
      error: "You can only edit your own messages",
      code: "FORBIDDEN",
    });
  });

  it("start-thread makes a branch of the room in the page's space and answers its id", async () => {
    const { client, calls } = recording({ channelId: NEW });
    const result = await writeForFrame(
      client,
      act("start-thread", ROOM, { messageId: MSG })
    );
    expect(calls).toEqual([
      [
        "chat.createChannel",
        {
          parentChannelId: ROOM,
          branchedFromMessageId: MSG,
          branchPurpose: "Thread",
          title: "Thread",
          inheritContext: true,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
    expect(result).toEqual({
      status: "approved",
      data: { result: "applied", id: NEW },
    });
  });

  it("a route choice answered meanwhile is stale; a started one applied", async () => {
    const choice = act("answer-route-choice", ROOM, {
      choiceMessageId: MSG,
      agentUserId: AGENT,
    });
    const started = recording({ status: "started", agentUserId: AGENT });
    expect(await writeForFrame(started.client, choice)).toEqual(APPLIED);
    expect(started.calls[0]![1]).toEqual({
      channelId: ROOM,
      choiceMessageId: MSG,
      agentUserId: AGENT,
    });
    const refused = recording({
      status: "refused",
      reason: "already_answered",
    });
    expect(await writeForFrame(refused.client, choice)).toMatchObject({
      status: "denied",
      data: { result: "stale" },
      error: ROUTE_CHOICE_MOVED_ON,
    });
  });

  it("trigger-automation runs in the page's space: its run's id, or its request", async () => {
    const ran = recording({
      status: "triggered",
      runId: NEW,
      proposalId: null,
    });
    expect(
      await writeForFrame(ran.client, act("trigger-automation", AUTOMATION))
    ).toEqual({ status: "approved", data: { result: "applied", id: NEW } });
    expect(ran.calls[0]![1]).toEqual({ id: AUTOMATION, workspaceId: "ws-1" });
    const held = recording({
      status: "proposed",
      runId: null,
      proposalId: NEW,
    });
    expect(
      await writeForFrame(held.client, act("trigger-automation", AUTOMATION))
    ).toEqual({
      status: "proposed",
      data: { result: "proposed" },
      proposalId: NEW,
    });
  });

  it("a bad verdict or a bad input sends nothing", async () => {
    const { client, calls } = recording({ ok: true });
    for (const request of [
      act("settle-relayed-answer", SESSION, { slot: "go", verdict: "maybe" }),
      act("react-to-message", MSG, {}),
      act("start-thread", ROOM, { messageId: "nope" }),
    ]) {
      expect((await writeForFrame(client, request)).status).toBe("denied");
    }
    expect(calls).toEqual([]);
  });
});

describe("a file attached in a room (attach_file)", () => {
  const file = (workspaceId: string | null = "ws-1") =>
    req(
      "attach_file",
      { fileName: "a.png", mimeType: "image/png", data: "AQID" },
      workspaceId
    );

  it("needs a space; nothing is uploaded without one", async () => {
    let uploads = 0;
    const result = await writeForFrame(recording({}).client, file(null), {
      uploadFile: async () => {
        uploads += 1;
        return { ok: true, fileId: NEW };
      },
    });
    expect(result).toEqual({ status: "denied", error: ATTACH_NEEDS_SPACE });
    expect(uploads).toBe(0);
  });

  it("uploads the bytes it carried in the page's space, answered as the send reads it", async () => {
    const seen: Array<{
      bytes: number[];
      type: string;
      name: string;
      ws: string;
    }> = [];
    const result = await writeForFrame(recording({}).client, file(), {
      uploadFile: async (p) => {
        seen.push({
          bytes: [...new Uint8Array(await p.file.arrayBuffer())],
          type: p.file.type,
          name: p.fileName,
          ws: p.workspaceId,
        });
        return { ok: true, fileId: NEW };
      },
    });
    expect(seen).toEqual([
      { bytes: [1, 2, 3], type: "image/png", name: "a.png", ws: "ws-1" },
    ]);
    expect(result).toEqual({
      status: "approved",
      data: {
        entityId: NEW,
        fileName: "a.png",
        mimeType: "image/png",
        size: 3,
      },
    });
  });

  it("a refused upload is denied", async () => {
    const result = await writeForFrame(recording({}).client, file(), {
      uploadFile: async () => ({ ok: false, status: 413 }),
    });
    expect(result.status).toBe("denied");
  });
});
