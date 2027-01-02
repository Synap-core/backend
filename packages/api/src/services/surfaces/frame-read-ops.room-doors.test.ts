/**
 * The room's doors (frame contract 50) through the frame read table
 * (`runFrameReadOp`). The procedures are stood in, so this pins the routing
 * and the param checks, not the floors (`frame-room-reads.test.ts` and
 * `channels/reactions-floor.pglite.test.ts` hold those).
 *
 * Rows, each ruling out a wrong outcome:
 *  - `chat.channel` asks the threads only when the frame does (rules out
 *    "every room read pays for its branch tree", and "the frame can never
 *    read them");
 *  - `chat.reactions` carries the asked ids as a list, and refuses a list
 *    holding something that is not an id (rules out "a bad id reads every
 *    reaction" or a 500 from the procedure);
 *  - `chat.branches` reads the tree rooted at the ONE channel named;
 *  - `chat.proposals` defaults to the pending requests, refuses an unknown
 *    status (rules out "an unknown status reads every request"), holds the
 *    limit to the cap;
 *  - `chat.slashables` reads in the host's space, its limit held;
 *  - `users.me` never hands the frame the email the procedure answers;
 *  - `files.image` needs a file's id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  calls: [] as Array<{ method: string; input: unknown }>,
}));

const recorder = (answer: (method: string) => unknown) => ({
  createCaller: () =>
    new Proxy(
      {},
      {
        get: (_t, method: string) => async (input: unknown) => {
          h.calls.push({ method, input });
          return answer(method);
        },
      }
    ),
});

vi.mock("../../routers/channels.js", () => ({
  channelsRouter: recorder((m) => ({ ok: m })),
}));
vi.mock("../../routers/users.js", () => ({
  usersRouter: recorder(() => ({
    id: "u1",
    email: "me@example.test",
    name: "Ana",
    avatarUrl: null,
    timezone: "UTC",
    timezoneChosen: false,
    locale: "en",
  })),
}));
vi.mock("./frame-room-reads.js", () => ({
  readChatProposals: async (_ctx: unknown, input: unknown) => {
    h.calls.push({ method: "readChatProposals", input });
    return { items: [] };
  },
  readChatSlashables: async (
    _ctx: unknown,
    workspaceId: unknown,
    limit: unknown
  ) => {
    h.calls.push({
      method: "readChatSlashables",
      input: { workspaceId, limit },
    });
    return {};
  },
  readFrameMedia: async (_ctx: unknown, id: unknown) => {
    h.calls.push({ method: "readFrameMedia", input: id });
    return {};
  },
  readFrameImage: async (_ctx: unknown, id: unknown) => {
    h.calls.push({ method: "readFrameImage", input: id });
    return {};
  },
}));

import { runFrameReadOp } from "./frame-read-ops.js";
import type { Context } from "../../types/context.js";

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const M1 = "22222222-2222-4222-8222-222222222222";
const M2 = "33333333-3333-4333-8333-333333333333";
const SPACE = "44444444-4444-4444-8444-444444444444";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;

beforeEach(() => {
  h.calls = [];
});

describe("the room's doors through the frame read table", () => {
  it("chat.channel asks the threads only when the frame does", async () => {
    await runFrameReadOp(viewer, "chat.channel", { channelId: CHANNEL }, null);
    await runFrameReadOp(
      viewer,
      "chat.channel",
      { channelId: CHANNEL, includeBranches: true },
      null
    );
    expect(
      h.calls.map((c) => [
        c.method,
        (c.input as { includeBranches?: unknown }).includeBranches,
      ])
    ).toEqual([
      ["getChannel", false],
      ["getChannel", true],
    ]);
  });

  it("chat.reactions carries the ids as a list; a non-id is refused, nothing read", async () => {
    await runFrameReadOp(
      viewer,
      "chat.reactions",
      { messageIds: `${M1},${M2}` },
      null
    );
    expect(h.calls).toEqual([
      { method: "getChannelReactions", input: { messageIds: [M1, M2] } },
    ]);
    h.calls = [];
    for (const messageIds of [`${M1},nope`, ""]) {
      await expect(
        runFrameReadOp(viewer, "chat.reactions", { messageIds }, null)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await expect(
      runFrameReadOp(viewer, "chat.reactions", {}, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toEqual([]);
  });

  it("chat.branches reads the tree rooted at the one channel named", async () => {
    await runFrameReadOp(viewer, "chat.branches", { channelId: CHANNEL }, null);
    expect(h.calls).toEqual([
      { method: "getBranchTree", input: { rootChannelId: CHANNEL } },
    ]);
    await expect(
      runFrameReadOp(viewer, "chat.branches", { channelId: "nope" }, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("chat.pins reads the pins of the one channel named", async () => {
    await runFrameReadOp(viewer, "chat.pins", { channelId: CHANNEL }, null);
    expect(h.calls).toEqual([
      { method: "listPinnedMessages", input: { channelId: CHANNEL } },
    ]);
    await expect(
      runFrameReadOp(viewer, "chat.pins", {}, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("chat.memberCandidates reads the one channel named", async () => {
    await runFrameReadOp(
      viewer,
      "chat.memberCandidates",
      { channelId: CHANNEL },
      null
    );
    expect(h.calls).toEqual([
      { method: "listRoomMemberCandidates", input: { channelId: CHANNEL } },
    ]);
  });

  it("chat.proposals defaults to pending, refuses an unknown status, holds the limit", async () => {
    await runFrameReadOp(
      viewer,
      "chat.proposals",
      { channelId: CHANNEL },
      null
    );
    await runFrameReadOp(
      viewer,
      "chat.proposals",
      { channelId: CHANNEL, status: "all", limit: 9999 },
      null
    );
    expect(h.calls).toEqual([
      {
        method: "readChatProposals",
        input: { channelId: CHANNEL, status: "pending" },
      },
      {
        method: "readChatProposals",
        input: { channelId: CHANNEL, status: "all", limit: 200 },
      },
    ]);
    h.calls = [];
    await expect(
      runFrameReadOp(
        viewer,
        "chat.proposals",
        { channelId: CHANNEL, status: "rejected" },
        null
      )
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(h.calls).toEqual([]);
  });

  it("chat.slashables reads in the host's space, its limit held", async () => {
    await runFrameReadOp(viewer, "chat.slashables", { limit: 500 }, SPACE);
    await runFrameReadOp(viewer, "chat.slashables", {}, null);
    expect(h.calls).toEqual([
      {
        method: "readChatSlashables",
        input: { workspaceId: SPACE, limit: 100 },
      },
      {
        method: "readChatSlashables",
        input: { workspaceId: null, limit: undefined },
      },
    ]);
  });

  it("users.me never hands the frame the email", async () => {
    const me = await runFrameReadOp(viewer, "users.me", {}, null);
    expect(me).toEqual({
      id: "u1",
      name: "Ana",
      avatarUrl: null,
      locale: "en",
      timezone: "UTC",
    });
    expect(JSON.stringify(me)).not.toContain("@");
  });

  it("files.image needs a file's id", async () => {
    await expect(
      runFrameReadOp(viewer, "files.image", {}, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      runFrameReadOp(viewer, "files.image", { id: "x" }, null)
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await runFrameReadOp(viewer, "files.image", { id: M1 }, null);
    expect(h.calls).toEqual([{ method: "readFrameImage", input: M1 }]);
  });

  it("files.media needs a file's id", async () => {
    const wrong: Array<Record<string, string>> = [{}, { id: "x" }];
    for (const params of wrong) {
      await expect(
        runFrameReadOp(viewer, "files.media", params, null)
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    }
    await runFrameReadOp(viewer, "files.media", { id: M1 }, null);
    expect(h.calls).toEqual([{ method: "readFrameMedia", input: M1 }]);
  });
});
