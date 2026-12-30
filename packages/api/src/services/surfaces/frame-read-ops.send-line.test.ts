/**
 * `sendLine.preview` through the frame read table (`runFrameReadOp`, frame
 * contract 70): the op reaches the pod's own preview as the viewer, with the
 * target the frame named and NOTHING else, and the answer is passed through
 * as the pod gave it. Each row rules out a wrong outcome:
 *  - the target (kind and id) is all that reaches the procedure: no viewContext,
 *    no lens param, no other param the frame sent (rules out "the frame
 *    steers the read");
 *  - the procedure is called with the viewer's own context (rules out "a
 *    read under another identity");
 *  - an unknown kind, a missing or malformed id is the frame's 400 and
 *    nothing is read (rules out "an id reaches a query unchecked");
 *  - the answer is passed through untrimmed, and a failed read (a target the
 *    viewer may not read: the procedure's NOT_FOUND) is thrown, never turned
 *    into an empty preview.
 * The procedure is stood in (`send-line.pglite.test.ts` holds its rules).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ ctx: unknown; input: unknown }>,
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../../routers/send-line.js", () => ({
  sendLineRouter: {
    createCaller: (ctx: unknown) => ({
      preview: async (input: unknown) => {
        h.calls.push({ ctx, input });
        if (!h.answer) throw new Error("no answer stood in");
        return h.answer();
      },
    }),
  },
}));

import { SEND_LINE_TARGET_KINDS } from "@synap-core/types/cell-bridge";
import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const TARGET = "55555555-5555-4555-8555-555555555555";
const SPACE = "33333333-3333-4333-8333-333333333333";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const PREVIEW = {
  name: "Launch plan",
  conversationId: null,
  holder: { kind: "somebody" },
  audience: { kind: "object_readers", objectKind: "track" },
  question: null,
};

beforeEach(() => {
  h.calls = [];
  h.answer = async () => PREVIEW;
});

describe("sendLine.preview", () => {
  it("passes the target and nothing else, as the viewer, and answers as the pod did", async () => {
    for (const kind of SEND_LINE_TARGET_KINDS) {
      h.calls = [];
      const answer = await runFrameReadOp(
        viewer,
        "sendLine.preview",
        {
          targetKind: kind,
          targetId: TARGET,
          // Params the frame is not given a say on.
          workspaceId: SPACE,
          viewContext: "forged",
          text: "x",
        },
        SPACE
      );
      expect(answer).toBe(PREVIEW);
      expect(h.calls).toHaveLength(1);
      expect(h.calls[0]!.input).toEqual({ target: { kind, id: TARGET } });
      expect(h.calls[0]!.ctx).toMatchObject({ userId: "u1" });
    }
  });

  it("refuses an unknown kind or a missing or malformed id (400), reading nothing", async () => {
    const refused: Array<Record<string, string>> = [
      { targetKind: "channel", targetId: TARGET },
      { targetId: TARGET },
      { targetKind: "track" },
      { targetKind: "track", targetId: "not-an-id" },
      { targetKind: "track", targetId: `${TARGET}' OR 1=1` },
    ];
    for (const params of refused) {
      await expect(
        runFrameReadOp(viewer, "sendLine.preview", params, null)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    expect(h.calls).toEqual([]);
  });

  it("a read the procedure refuses is thrown, never an empty preview", async () => {
    h.answer = async () => {
      throw Object.assign(new Error("Not found"), { code: "NOT_FOUND" });
    };
    await expect(
      runFrameReadOp(
        viewer,
        "sendLine.preview",
        { targetKind: "session", targetId: TARGET },
        null
      )
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
