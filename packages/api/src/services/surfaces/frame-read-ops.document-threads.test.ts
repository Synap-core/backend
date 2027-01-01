/**
 * A document's comment threads (`comments.threads`, frame contract 68)
 * through the frame read table: which document the comments read gets, and
 * the lean answer. `comments.list` and the author names are stood in, so
 * this pins the routing, not the floor (the procedure's own,
 * `listObjectComments`).
 *
 * Rows, each ruling out a wrong outcome:
 *  - on a surface with a document: THAT document, in the asked state (rules
 *    out reading another object, or always the open threads);
 *  - a frame cannot name another document: a `documentId` in its params is
 *    never read, and the door's params drop it (rules out a frame reading
 *    another object's comments);
 *  - a surface with no document is refused, nothing read (rules out an
 *    empty list dressed as "no comments");
 *  - the surface's document: a page is its own, a cell or a draft the host's,
 *    a board, a room or a review none (rules out a board's or a room's id
 *    taken as a document);
 *  - the answer is lean and names its authors; a failed read is thrown.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
import { pickBridgeParams } from "@synap-core/types/cell-bridge";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ ctx: unknown; input: unknown }>,
  named: [] as string[][],
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../../routers/comments.js", () => ({
  commentsRouter: {
    createCaller: (ctx: unknown) => ({
      list: async (input: unknown) => {
        h.calls.push({ ctx, input });
        if (!h.answer) throw new Error("no answer stood in");
        return h.answer();
      },
    }),
  },
}));

vi.mock("../../utils/resolve-actor-names.js", () => ({
  resolveActorNames: async (ids: string[]) => {
    h.named.push(ids);
    return new Map([
      ["agent-1", "Claude"],
      ["u1", "Antoine"],
    ]);
  },
}));

import { frameSurfaceDocumentId, runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const DOC = "66666666-6666-4666-8666-666666666666";
const OTHER_DOC = "77777777-7777-4777-8777-777777777777";
const viewer = { userId: "u1", workspaceId: SPACE } as unknown as Context;
const at = new Date("2026-12-28T10:00:00.000Z");
const listing = {
  channelId: "c1",
  counts: { open: 1, resolved: 0 },
  threads: [
    {
      id: "m1",
      content: "Which price should we pick?",
      userId: "u1",
      authorType: "ai_agent",
      agentUserId: "agent-1",
      timestamp: at,
      anchor: {
        kind: "document",
        documentId: DOC,
        quote: "the price",
        revision: 4,
      },
      canResolve: true,
      resolvedAt: null,
      resolvedBy: null,
      replyCount: 0,
      replies: [],
      ask: {
        sessionId: "s1",
        slotKey: "price",
        askVersion: 2,
        state: null,
        answer: null,
        closed: null,
        settledBy: null,
        canAnswer: true,
      },
    },
  ],
};

beforeEach(() => {
  h.calls = [];
  h.named = [];
  h.answer = async () => listing;
});

describe("comments.threads through the frame read table", () => {
  it("reads the threads of the surface's document, open by default, and answers them lean and named", async () => {
    const answer = await runFrameReadOp(
      viewer,
      "comments.threads",
      {},
      SPACE,
      null,
      { documentId: DOC }
    );
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.input).toEqual({
      object: { type: "document", id: DOC },
      state: "open",
    });
    expect(h.named).toEqual([["agent-1"]]);
    expect(answer).toEqual({
      state: "open",
      channelId: "c1",
      counts: { open: 1, resolved: 0 },
      threads: [
        {
          id: "m1",
          authorId: "agent-1",
          authorName: "Claude",
          authorType: "ai_agent",
          timestamp: at.toISOString(),
          content: "Which price should we pick?",
          anchor: { kind: "document", quote: "the price" },
          resolvedAt: null,
          replyCount: 0,
          replies: [],
          ask: listing.threads[0]!.ask,
        },
      ],
    });
  });

  it("reads the resolved threads when asked", async () => {
    await runFrameReadOp(
      viewer,
      "comments.threads",
      { state: "resolved" },
      SPACE,
      null,
      { documentId: DOC }
    );
    expect(h.calls[0]!.input).toEqual({
      object: { type: "document", id: DOC },
      state: "resolved",
    });
  });

  it("never reads a document the frame names: the surface's, and the door drops the param", async () => {
    await runFrameReadOp(
      viewer,
      "comments.threads",
      { documentId: OTHER_DOC } as never,
      SPACE,
      null,
      { documentId: DOC }
    );
    expect(h.calls[0]!.input).toEqual({
      object: { type: "document", id: DOC },
      state: "open",
    });
    expect(
      pickBridgeParams("comments.threads", {
        documentId: OTHER_DOC,
        state: "resolved",
      })
    ).toEqual({ state: "resolved" });
  });

  it("refuses a surface with no document, and reads nothing", async () => {
    await expect(
      runFrameReadOp(viewer, "comments.threads", {}, SPACE)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      runFrameReadOp(
        viewer,
        "comments.threads",
        { documentId: DOC } as never,
        SPACE
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toHaveLength(0);
  });

  it("throws a failed read, never 'no comments'", async () => {
    h.answer = async () => {
      throw new TRPCError({ code: "NOT_FOUND", message: "Object not found" });
    };
    await expect(
      runFrameReadOp(viewer, "comments.threads", {}, SPACE, null, {
        documentId: DOC,
      })
    ).rejects.toThrow(/Object not found/);
  });
});

describe("the document a frame is drawn for", () => {
  it("is a page's own id, the host's for a cell or a draft, and none for any other surface", () => {
    expect(frameSurfaceDocumentId({ kind: "document", id: DOC })).toBe(DOC);
    // A page is its own document, whatever the host stamps.
    expect(
      frameSurfaceDocumentId({ kind: "document", id: DOC }, OTHER_DOC)
    ).toBe(DOC);
    expect(frameSurfaceDocumentId({ kind: "cell" }, DOC)).toBe(DOC);
    expect(frameSurfaceDocumentId({ kind: "draft" }, DOC)).toBe(DOC);
    expect(frameSurfaceDocumentId({ kind: "cell" })).toBeNull();
    expect(frameSurfaceDocumentId({ kind: "cell" }, null)).toBeNull();
    for (const kind of ["board", "room", "proposal", "cell-version"]) {
      expect(frameSurfaceDocumentId({ kind }, DOC)).toBeNull();
    }
  });
});
