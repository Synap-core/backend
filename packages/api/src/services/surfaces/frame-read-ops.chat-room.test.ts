/**
 * The room's frame reads (frame contract 37) through the frame read table
 * (`runFrameReadOp`): `chat.channel` with `includePlace`, `chat.mentionables`
 * and `chat.search`. The chat procedures are stood in, so this pins the
 * routing, not the floor (`mentionables.pglite.test.ts` holds that).
 *
 * Rows, each ruling out a wrong outcome:
 *  - `chat.channel` asks the place only when the frame does (rules out "every
 *    room read pays for the place");
 *  - `chat.mentionables` carries the channel, the query, the known kinds and a
 *    limit held to the cap (rules out "a frame reads 10 000 rows");
 *  - kinds asked and none known: refused, nothing read (rules out "an unknown
 *    kind widens the read to every kind");
 *  - `chat.search` needs a query and holds its limit to the cap.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; input: Record<string, unknown> }>,
}));

vi.mock("../../routers/channels.js", () => ({
  channelsRouter: {
    createCaller: () =>
      new Proxy(
        {},
        {
          get:
            (_t, method: string) => async (input: Record<string, unknown>) => {
              h.calls.push({ method, input });
              return { ok: method };
            },
        }
      ),
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;

beforeEach(() => {
  h.calls = [];
});

describe("the room's reads through the frame read table", () => {
  it("chat.channel asks the place only when the frame does", async () => {
    await runFrameReadOp(viewer, "chat.channel", { channelId: CHANNEL }, null);
    await runFrameReadOp(
      viewer,
      "chat.channel",
      { channelId: CHANNEL, includePlace: true },
      null
    );
    expect(h.calls.map((c) => [c.method, c.input.includePlace])).toEqual([
      ["getChannel", false],
      ["getChannel", true],
    ]);
  });

  it("chat.mentionables carries the channel, the query, the known kinds and a held limit", async () => {
    await runFrameReadOp(
      viewer,
      "chat.mentionables",
      {
        channelId: CHANNEL,
        query: "ana",
        kinds: "human,bogus,entity",
        limit: 500,
      },
      null
    );
    expect(h.calls).toEqual([
      {
        method: "listMentionables",
        input: {
          channelId: CHANNEL,
          query: "ana",
          kinds: ["human", "entity"],
          limit: 50,
        },
      },
    ]);
  });

  it("chat.mentionables with kinds asked and none known is refused, nothing read", async () => {
    await expect(
      runFrameReadOp(
        viewer,
        "chat.mentionables",
        { channelId: CHANNEL, kinds: "bogus" },
        null
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toEqual([]);
  });

  it("chat.search needs a query and holds its limit to the cap", async () => {
    await expect(
      runFrameReadOp(viewer, "chat.search", { channelId: CHANNEL }, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await runFrameReadOp(
      viewer,
      "chat.search",
      { channelId: CHANNEL, query: " deploy ", limit: 999 },
      null
    );
    expect(h.calls).toEqual([
      {
        method: "searchMessages",
        input: { channelId: CHANNEL, query: "deploy", limit: 50 },
      },
    ]);
  });
});
