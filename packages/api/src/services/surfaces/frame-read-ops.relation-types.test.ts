/**
 * The relation types (`relations.types`, frame contract 61) through the frame
 * read table (`runFrameReadOp`): what a board's frame offers when an arrow
 * between two records is saved as a relation. `relations.listTypes` is stood
 * in, so this pins the routing, not the floor (the procedure's own).
 *
 * Rows, each ruling out a wrong outcome:
 *  - read in the door's space (its context), answered as the procedure's own
 *    (rules out "read in the viewer's ambient space" and a reshaped answer the
 *    app's hook cannot read);
 *  - a failed read is thrown, never "no types".
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  calls: [] as unknown[],
  answer: null as null | (() => Promise<unknown>),
}));

vi.mock("../../routers/relations.js", () => ({
  relationsRouter: {
    createCaller: (ctx: unknown) => ({
      listTypes: async () => {
        h.calls.push(ctx);
        if (!h.answer) throw new Error("no answer stood in");
        return h.answer();
      },
    }),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const types = { types: [{ type: "works_at", label: "Works at" }] };

beforeEach(() => {
  h.calls = [];
  h.answer = async () => types;
});

describe("relations.types through the frame read table", () => {
  it("reads the types in the door's space and answers the procedure's own", async () => {
    const answer = await runFrameReadOp(viewer, "relations.types", {}, SPACE);
    expect(h.calls).toHaveLength(1);
    expect((h.calls[0] as { workspaceId: string }).workspaceId).toBe(SPACE);
    expect(answer).toEqual(types);
  });

  it("throws a failed read, never 'no types'", async () => {
    h.answer = async () => {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "boom" });
    };
    await expect(
      runFrameReadOp(viewer, "relations.types", {}, SPACE)
    ).rejects.toThrow(/boom/);
  });
});
