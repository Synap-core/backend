/**
 * The links leaving some things (`relations.from`, frame contract 30) through
 * the frame read table (`runFrameReadOp`): what a graph view's frame reads to
 * draw the relations among its rows. `relations.list` is stood in, so this
 * pins the routing, not the floor (the procedure's own tests hold that).
 *
 * Rows, each ruling out a wrong outcome:
 *  - the things ride as `sourceIds` to `relations.list`, read in the door's
 *    space (its context), with the page the frame asked, and the answer is
 *    the lean fold (rules out "the frame gets the relation rows whole");
 *  - no limit asked: one page of `RELATIONS_FROM_PAGE_MAX` (rules out "the
 *    procedure's default 100 quietly cuts a dense view");
 *  - no `sourceIds`: refused as the caller's error, nothing read (rules out
 *    "an unbounded read of every relation of the space");
 *  - a failed read is thrown, never "no links".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ ctx: unknown; input: Record<string, unknown> }>,
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../../routers/relations.js", () => ({
  relationsRouter: {
    createCaller: (ctx: unknown) => ({
      list: async (input: Record<string, unknown>) => {
        h.calls.push({ ctx, input });
        if (!h.answer) throw new Error("no answer stood in");
        return h.answer();
      },
    }),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const SPACE = "33333333-3333-4333-8333-333333333333";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;

beforeEach(() => {
  h.calls = [];
  h.answer = async () => ({
    relations: [
      {
        id: "r1",
        sourceEntityId: A,
        targetEntityId: B,
        type: "works_at",
        metadata: { secret: true },
      },
    ],
  });
});

describe("relations.from through the frame read table", () => {
  it("reads the links leaving the things asked, in the door's space, and answers the lean fold", async () => {
    const answer = await runFrameReadOp(
      viewer,
      "relations.from",
      { sourceIds: `${A},${B}`, limit: 2, offset: 4, type: "works_at" },
      SPACE
    );
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]!.input).toEqual({
      sourceIds: [A, B],
      type: "works_at",
      limit: 2,
      offset: 4,
    });
    expect((h.calls[0]!.ctx as { workspaceId: string }).workspaceId).toBe(
      SPACE
    );
    expect(answer).toEqual({
      edges: [{ id: "r1", source: A, target: B, relation: "works_at" }],
      hasMore: false,
    });
  });

  it("reads a whole page of 500 when the frame names no limit", async () => {
    await runFrameReadOp(viewer, "relations.from", { sourceIds: A }, SPACE);
    expect(h.calls[0]!.input).toEqual({
      sourceIds: [A],
      limit: 500,
      offset: 0,
    });
  });

  it("refuses a read with no things, reading nothing", async () => {
    await expect(
      runFrameReadOp(viewer, "relations.from", {}, SPACE)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toHaveLength(0);
  });

  it("throws a failed read, never 'no links'", async () => {
    h.answer = async () => {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "boom" });
    };
    await expect(
      runFrameReadOp(viewer, "relations.from", { sourceIds: A }, SPACE)
    ).rejects.toThrow(/boom/);
  });
});
