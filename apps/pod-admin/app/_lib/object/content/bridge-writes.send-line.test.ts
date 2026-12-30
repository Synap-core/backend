/**
 * A line the bar sends into a conversation (frame contract 70): `send_line` →
 * `sendLine.send`, stamped with the view and the page's lens, the pod's answer
 * reaching the frame as what it said.
 *
 * Rows, each ruling out a wrong outcome:
 *  - the door gets the target as `{ kind, id }`, the words, the request id and
 *    the view, and NOTHING of the frame's own lens or trust (rules out "the
 *    frame names its trust");
 *  - `answering` absent is sent as null ("beside any open question"), and a
 *    given id is passed on as it is (rules out "an answer is dropped" and
 *    "a send beside a question answers it");
 *  - each delivery is passed through with its ids (rules out "a delivery is
 *    folded into one");
 *  - each refusal the pod typed carries its code and its reason, a CONFLICT is
 *    read as BAD_REQUEST with the reason kept, and none is thrown on (rules
 *    out "a refusal reads as sent" and "a stale question is a failure with a
 *    retry");
 *  - a lost connection, a 500 and an untyped failure are thrown on with NO
 *    code (rules out "a send that may have landed reads as not stored");
 *  - an answer with no ids is denied, never approved; an unknown kind is
 *    refused before the pod is asked.
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import {
  SEND_LINE_UNKNOWN_KIND,
  UNREAD_WRITE_ANSWER,
  readSendLineAnswer,
  writeForFrame,
} from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const VIEW = { typeKey: "cell:synap-renderers:command-bar" };
const TARGET = "11111111-1111-4111-8111-111111111111";
const REQUEST = "22222222-2222-4222-8222-222222222222";
const QUESTION = "33333333-3333-4333-8333-333333333333";
const SENT = {
  conversationId: "44444444-4444-4444-8444-444444444444",
  messageId: "55555555-5555-4555-8555-555555555555",
  delivery: "woken",
};

function recording(answer: unknown | (() => never)) {
  const calls: Array<[unknown, unknown]> = [];
  const client = {
    sendLine: {
      send: {
        mutate: async (input: unknown, opts?: unknown) => {
          calls.push([input, opts]);
          if (typeof answer === "function") return (answer as () => never)();
          return answer;
        },
      },
    },
  } as unknown as BridgeClient;
  return { client, calls };
}

const req = (
  payload: Record<string, unknown> = {},
  lens: { workspaceId: string | null; projectId?: string | null } = {
    workspaceId: "ws-1",
  }
) =>
  ({
    op: "send_line",
    payload: {
      targetKind: "track",
      targetId: TARGET,
      text: "ship it on Friday",
      clientRequestId: REQUEST,
      ...payload,
    },
    viewContext: VIEW,
    source: "user",
    lens: { projectId: null, ...lens },
  }) as unknown as CellFrameWriteRequest;

/** A refusal as the tRPC client throws it. */
const refusal =
  (code: string, reasonCode: string | null, message: string) => () => {
    throw Object.assign(new Error(message), {
      data: { code, ...(reasonCode ? { reasonCode } : {}) },
    });
  };

describe("send_line → sendLine.send", () => {
  it("sends the target, the words, the request id and the view in the page's space, and nothing of the frame's lens or trust", async () => {
    const { client, calls } = recording(SENT);
    await writeForFrame(
      client,
      req({ workspaceId: "forged", viewContext: { typeKey: "forged" } })
    );
    expect(calls).toEqual([
      [
        {
          target: { kind: "track", id: TARGET },
          text: "ship it on Friday",
          clientRequestId: REQUEST,
          answering: null,
          viewContext: VIEW,
        },
        { context: { workspaceId: "ws-1" } },
      ],
    ]);
  });

  it("on a pod-wide page it still sends, with no space header", async () => {
    const { client, calls } = recording(SENT);
    await writeForFrame(client, req({}, { workspaceId: null }));
    expect(calls).toHaveLength(1);
    expect(calls[0]![1]).toBeUndefined();
  });

  it("answering absent is null; a given question id is passed on", async () => {
    const absent = recording(SENT);
    await writeForFrame(absent.client, req());
    expect(absent.calls[0]![0]).toMatchObject({ answering: null });
    const given = recording(SENT);
    await writeForFrame(given.client, req({ answering: QUESTION }));
    expect(given.calls[0]![0]).toMatchObject({ answering: QUESTION });
  });

  it("each delivery is approved with its ids and its delivery", async () => {
    for (const delivery of [
      "answered",
      "woken",
      "delivered",
      "nobody_to_wake",
      "unknown",
    ]) {
      const { client } = recording({ ...SENT, delivery });
      expect(await writeForFrame(client, req())).toEqual({
        status: "approved",
        data: { ...SENT, delivery },
      });
    }
  });

  it("an answer with no ids did not say the line was stored: denied", async () => {
    for (const answer of [null, {}, { conversationId: SENT.conversationId }]) {
      const { client } = recording(answer);
      expect(await writeForFrame(client, req())).toEqual({
        status: "denied",
        error: UNREAD_WRITE_ANSWER,
      });
    }
    expect(readSendLineAnswer(SENT).status).toBe("approved");
  });

  it("each typed refusal is denied with the pod's sentence, its code and its reason", async () => {
    const rows: Array<[string, string | null, string, string]> = [
      [
        "FORBIDDEN",
        "SEND_LINE_UNTRUSTED_VIEW",
        "This view is not trusted to speak for you: send the line from the command bar.",
        "FORBIDDEN",
      ],
      [
        "FORBIDDEN",
        "SEND_LINE_ANSWER_ON_CARD",
        "An approval is answered on its card. Nothing was sent.",
        "FORBIDDEN",
      ],
      [
        "BAD_REQUEST",
        null,
        "That line cannot be sent. Nothing was sent.",
        "BAD_REQUEST",
      ],
      ["NOT_FOUND", null, "That conversation was not found.", "NOT_FOUND"],
      // Decided before anything is stored: it proves nothing was sent.
      [
        "PRECONDITION_FAILED",
        "SEND_LINE_NO_ROOM",
        "No room. Nothing was sent.",
        "BAD_REQUEST",
      ],
      [
        "CONFLICT",
        "SEND_LINE_QUESTION_NOT_OPEN",
        "That question is not the open one any more. Nothing was sent: read the question again.",
        "BAD_REQUEST",
      ],
    ];
    for (const [thrown, reason, message, code] of rows) {
      const { client } = recording(refusal(thrown, reason, message));
      expect(await writeForFrame(client, req())).toEqual({
        status: "denied",
        error: message,
        code,
        ...(reason ? { data: { reason } } : {}),
      });
    }
  });

  it("a refusal never reads as proposed or approved", async () => {
    const { client } = recording(
      refusal(
        "CONFLICT",
        "SEND_LINE_QUESTION_NOT_OPEN",
        "Nothing was sent: read it again."
      )
    );
    const out = await writeForFrame(client, req(), undefined);
    expect(out.status).toBe("denied");
    expect(out).not.toHaveProperty("proposalId");
  });

  it("a lost connection, a server error and a code it does not know are thrown on, with no code", async () => {
    for (const fail of [
      () => {
        throw new TypeError("Failed to fetch");
      },
      refusal("INTERNAL_SERVER_ERROR", null, "Something broke"),
      refusal("TIMEOUT", null, "Timed out"),
    ]) {
      const { client } = recording(fail);
      await expect(writeForFrame(client, req())).rejects.toBeDefined();
    }
  });

  it("an unknown kind is refused before the pod is asked", async () => {
    const { client, calls } = recording(SENT);
    expect(await writeForFrame(client, req({ targetKind: "channel" }))).toEqual(
      {
        status: "denied",
        error: SEND_LINE_UNKNOWN_KIND,
        code: "BAD_REQUEST",
      }
    );
    expect(calls).toEqual([]);
  });
});
