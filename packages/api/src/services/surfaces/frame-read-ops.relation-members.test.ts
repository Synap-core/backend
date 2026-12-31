/**
 * A record's members (`relations.members`, frame contract 71) through the frame
 * read table (`runFrameReadOp`): a playlist's songs, in the service's order,
 * one page at a time. `relations.members` is stood in, so this pins the
 * routing and the bounds; the order, the floors and the counts are
 * `readMembers`' own (`member-sync.pglite.test.ts`, "the ordered read").
 *
 * Rows, each ruling out a wrong outcome:
 *  - the record, the page and the door's space reach the procedure as given
 *    (rules out "a frame reads in the viewer's ambient space" and "the page is
 *    dropped, so every page is the first");
 *  - the pages of one record are the procedure's own, offsets passed on
 *    unchanged (rules out "a second order or a second query in the frame");
 *  - a limit above the page cap and an offset below zero are held to the
 *    bounds, not passed on (rules out "a frame reads the whole list at once");
 *  - no record is a 400 and nothing is read (rules out "no id reads all");
 *  - a refused or failed read is thrown, never an empty list (rules out "a
 *    failure is a list with no songs").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ ctx: unknown; input: unknown }>,
  answer: null as null | ((input: unknown) => Promise<unknown>),
}));

vi.mock("../../routers/relations.js", () => ({
  relationsRouter: {
    createCaller: (ctx: unknown) => ({
      members: async (input: unknown) => {
        h.calls.push({ ctx, input });
        if (!h.answer) throw new Error("no answer stood in");
        return h.answer(input);
      },
    }),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const SPACE = "33333333-3333-4333-8333-333333333333";
const PLAYLIST = "44444444-4444-4444-8444-444444444444";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;

/** The procedure's pages of a list of seven, by its own limit and offset. */
const songs = ["A", "B", "C", "D", "E", "F", "G"];
const pageOf = async (input: unknown) => {
  const { limit = 50, offset } = input as { limit?: number; offset: number };
  return { members: songs.slice(offset, offset + limit), total: songs.length };
};

beforeEach(() => {
  h.calls = [];
  h.answer = pageOf;
});

describe("relations.members through the frame read table", () => {
  it("reads the record's page in the door's space and answers the procedure's own", async () => {
    const answer = await runFrameReadOp(
      viewer,
      "relations.members",
      { id: PLAYLIST, limit: 3, offset: 3 },
      SPACE
    );
    expect(h.calls).toHaveLength(1);
    expect((h.calls[0]!.ctx as { workspaceId: string }).workspaceId).toBe(
      SPACE
    );
    expect(h.calls[0]!.input).toEqual({
      entityId: PLAYLIST,
      limit: 3,
      offset: 3,
    });
    expect(answer).toEqual({ members: ["D", "E", "F"], total: 7 });
  });

  it("passes the link type the page means on, and sends none when none is given", async () => {
    await runFrameReadOp(
      viewer,
      "relations.members",
      { id: PLAYLIST, type: "has_track", limit: 3 },
      SPACE
    );
    await runFrameReadOp(
      viewer,
      "relations.members",
      { id: PLAYLIST, limit: 3 },
      SPACE
    );
    expect(h.calls.map((c) => c.input)).toEqual([
      { entityId: PLAYLIST, type: "has_track", limit: 3, offset: 0 },
      { entityId: PLAYLIST, limit: 3, offset: 0 },
    ]);
  });

  it("keeps the order across pages: each page starts where the last stopped, and the total is the same", async () => {
    const read = (offset: number) =>
      runFrameReadOp(
        viewer,
        "relations.members",
        { id: PLAYLIST, limit: 3, offset },
        SPACE
      ) as Promise<{ members: string[]; total: number }>;
    const pages = [await read(0), await read(3), await read(6)];
    expect(pages.flatMap((p) => p.members)).toEqual(songs);
    expect(pages.map((p) => p.total)).toEqual([7, 7, 7]);
  });

  it("leaves the page size to the procedure's default when none is given, from the first row", async () => {
    await runFrameReadOp(viewer, "relations.members", { id: PLAYLIST }, SPACE);
    expect(h.calls[0]!.input).toEqual({ entityId: PLAYLIST, offset: 0 });
  });

  it("holds the page to the bounds: at most 100 rows, never before the first", async () => {
    await runFrameReadOp(
      viewer,
      "relations.members",
      { id: PLAYLIST, limit: 5000, offset: -4 },
      SPACE
    );
    await runFrameReadOp(
      viewer,
      "relations.members",
      { id: PLAYLIST, limit: 0, offset: 999_999_999 },
      SPACE
    );
    expect(h.calls.map((c) => c.input)).toEqual([
      { entityId: PLAYLIST, limit: 100, offset: 0 },
      { entityId: PLAYLIST, limit: 1, offset: 100_000 },
    ]);
  });

  it("is a 400 with no record, and reads nothing", async () => {
    await expect(
      runFrameReadOp(viewer, "relations.members", { limit: 10 }, SPACE)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toHaveLength(0);
  });

  it("throws a refused or failed read, never 'no songs'", async () => {
    h.answer = async () => {
      throw new TRPCError({ code: "FORBIDDEN", message: "No access." });
    };
    await expect(
      runFrameReadOp(viewer, "relations.members", { id: PLAYLIST }, SPACE)
    ).rejects.toThrow(/No access/);
    h.answer = async () => {
      throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "boom" });
    };
    await expect(
      runFrameReadOp(viewer, "relations.members", { id: PLAYLIST }, SPACE)
    ).rejects.toThrow(/boom/);
  });
});
