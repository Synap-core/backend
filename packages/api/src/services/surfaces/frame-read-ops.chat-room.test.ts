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
 *  - `chat.search` needs a query and holds its limit to the cap;
 *  - `chat.mentionables` with no channel (the command bar, wave 6f5b924c)
 *    reads the door's lens as its place, never refused for want of a room
 *    and never the room door (rules out "the bar has no `@`" and "a frame
 *    names the place");
 *  - on a project's page, the project and its spaces as the place, held to
 *    the project read's cap (rules out "a project reads only its home
 *    space" and "a project of 50 spaces reads 50").
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; input: Record<string, unknown> }>,
}));

vi.mock("../../routers/channels/mentionables.js", () => ({
  listMentionables: async (_ctx: unknown, input: Record<string, unknown>) => {
    h.calls.push({ method: "service.listMentionables", input });
    return { mentionables: [], hashables: [] };
  },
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

import { CELL_BRIDGE_PROJECT_MAX_SPACES } from "@synap-core/types/cell-bridge";
import { readProjectMentionables, runFrameReadOp } from "./frame-read-ops.js";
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

  it("chat.mentionables with no channel reads the door's lens as its place", async () => {
    const SPACE = "22222222-2222-4222-8222-222222222222";
    await runFrameReadOp(
      viewer,
      "chat.mentionables",
      { query: "ana", kinds: "human,ai_agent" },
      SPACE
    );
    await runFrameReadOp(viewer, "chat.mentionables", { query: "ana" }, null);
    expect(h.calls).toEqual([
      {
        method: "service.listMentionables",
        input: {
          query: "ana",
          kinds: ["human", "ai_agent"],
          limit: 20,
          place: { kind: "space", workspaceId: SPACE },
        },
      },
      {
        method: "service.listMentionables",
        input: {
          query: "ana",
          limit: 20,
          place: { kind: "space", workspaceId: null },
        },
      },
    ]);
  });

  it("on a project's page, the project and its spaces are the place, held to the cap", async () => {
    const count = CELL_BRIDGE_PROJECT_MAX_SPACES + 3;
    const spaces = Array.from({ length: count }, (_, i) => `ws-${i}`);
    await readProjectMentionables(viewer, "p-1", spaces, false, { limit: 5 });
    await readProjectMentionables(viewer, "p-1", spaces, true, { limit: 5 });
    const place = (recordsInSpacesOnly: boolean) => ({
      kind: "project",
      projectId: "p-1",
      workspaceIds: spaces.slice(0, CELL_BRIDGE_PROJECT_MAX_SPACES),
      recordsInSpacesOnly,
    });
    expect(h.calls).toEqual([
      {
        method: "service.listMentionables",
        input: { limit: 5, place: place(false) },
      },
      // A key bound to a space or granted some: its spaces' records only.
      {
        method: "service.listMentionables",
        input: { limit: 5, place: place(true) },
      },
    ]);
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
