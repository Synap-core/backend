/**
 * The room's doors that are more than one procedure call (frame contract
 * 45, `frame-room-reads.ts`). The doors underneath are stood in: this pins
 * what the reader does around them.
 *
 * Rows, each ruling out a wrong outcome:
 *  - `chat.proposals` on a channel the viewer cannot read: NOT_FOUND and the
 *    list never asked (rules out "requests of a hidden room leak through
 *    `threadId`"); on one they read: the list narrowed to it, no space
 *    filter, the limit held;
 *  - `chat.slashables`: a failing source is NAMED, the others still answer
 *    (rules out "one failure blanks the menu" and "failure reads empty");
 *  - `files.image`: the file door's refusal keeps its kind (403 FORBIDDEN,
 *    404 NOT_FOUND); an SVG or a file past the cap is refused BEFORE its
 *    bytes are read; bytes past the cap are refused even when the stored
 *    size lied; a drawable image answers its base64.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  visible: true,
  listCalls: [] as unknown[],
  failing: new Set<string>(),
  readable: null as unknown,
  listItems: [] as unknown[],
  downloads: 0,
  bytes: Buffer.from([1, 2, 3]),
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, { db: {} })
);
vi.mock("../../utils/channel-visibility.js", () => ({
  canUserSeeChannel: async () => h.visible,
}));
vi.mock("../../routers/proposals.js", () => ({
  proposalsRouter: {
    createCaller: () => ({
      list: async (input: unknown) => {
        h.listCalls.push(input);
        return { items: h.listItems, pagination: { hasMore: false } };
      },
    }),
  },
}));
const source = (name: string, answer: unknown) => async () => {
  if (h.failing.has(name)) throw new Error(`${name} down`);
  return answer;
};
vi.mock("../../routers/intelligence.js", () => ({
  intelligenceRouter: {
    createCaller: () => ({
      listCommands: source("commands", {
        commands: [{ id: "c1", title: "C" }],
      }),
    }),
  },
}));
vi.mock("../../routers/playbooks.js", () => ({
  playbooksRouter: {
    createCaller: () => ({
      listAllPage: source("playbooks", {
        playbooks: [{ id: "p1", name: "P" }],
        nextCursor: null,
      }),
    }),
  },
}));
vi.mock("../../routers/skills.js", () => ({
  skillsRouter: {
    createCaller: () => ({
      list: source("skills", { skills: [{ id: "s1", name: "S" }] }),
    }),
  },
}));
vi.mock("../../routers/tools.js", () => ({
  toolsRouter: {
    createCaller: () => ({ list: source("tools", [{ id: "t1", name: "T" }]) }),
  },
}));
vi.mock("../../routers/file-upload.js", () => ({
  readableFileEntity: async () => h.readable,
}));
vi.mock("@synap/storage", () => ({
  storage: {
    downloadBuffer: async () => {
      h.downloads += 1;
      return h.bytes;
    },
  },
}));

import {
  FILE_IMAGE_FRAME_LARGE_MAX_BYTES,
  FILE_IMAGE_FRAME_MAX_BYTES,
  FILE_MEDIA_FRAME_MAX_BYTES,
} from "@synap-core/types/cell-bridge";
import {
  readChatProposals,
  readChatSlashables,
  readFrameImage,
  readFrameMedia,
} from "./frame-room-reads.js";
import type { Context } from "../../types/context.js";

const CHANNEL = "11111111-1111-4111-8111-111111111111";
const FILE = "22222222-2222-4222-8222-222222222222";
const viewer = { userId: "u1", workspaceId: null } as unknown as Context;
const file = (over: Record<string, unknown> = {}) => ({
  ok: true,
  entity: {
    id: FILE,
    storageKey: "k",
    mimeType: "image/png",
    size: 3,
    deletedAt: null,
    ...over,
  },
});

beforeEach(() => {
  h.visible = true;
  h.listCalls = [];
  h.listItems = [];
  h.failing = new Set();
  h.readable = file();
  h.downloads = 0;
  h.bytes = Buffer.from([1, 2, 3]);
});

describe("a room's requests (chat.proposals)", () => {
  it("a channel the viewer cannot read is NOT_FOUND, the list never asked", async () => {
    h.visible = false;
    await expect(
      readChatProposals(viewer, { channelId: CHANNEL, status: "pending" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(h.listCalls).toEqual([]);
  });

  it("narrows the list to the channel, no space filter, the limit held", async () => {
    await readChatProposals(viewer, {
      channelId: CHANNEL,
      status: "all",
      limit: 5000,
    });
    expect(h.listCalls).toEqual([
      { threadId: CHANNEL, status: "all", limit: 200, offset: 0 },
    ]);
  });

  it("no person reaches the frame by their email; display names and the row's data stay", async () => {
    h.listItems = [
      {
        id: "p1",
        status: "pending",
        sourceMessageId: "m1",
        data: { title: "Pricing note" },
        authorName: "ana@example.com",
        agentActorName: "Claude Code",
        onBehalfOfName: "ana@example.com",
        approverName: "Bob",
        principal: { kind: "delegated", name: "ana@example.com" },
        review: { actorName: "ana@example.com", changes: [] },
      },
    ];
    const answer = (await readChatProposals(viewer, {
      channelId: CHANNEL,
      status: "all",
    })) as { items: Record<string, unknown>[]; pagination: unknown };
    expect(JSON.stringify(answer)).not.toContain("@");
    expect(answer.items).toEqual([
      {
        id: "p1",
        status: "pending",
        sourceMessageId: "m1",
        data: { title: "Pricing note" },
        agentActorName: "Claude Code",
        approverName: "Bob",
        principal: { kind: "delegated" },
        review: { changes: [] },
      },
    ]);
    expect(answer.pagination).toEqual({ hasMore: false });
  });
});

describe("the / menu (chat.slashables)", () => {
  it("names a failing source; the others still answer", async () => {
    h.failing.add("tools");
    const a = await readChatSlashables(viewer, null);
    expect(a.unavailable).toEqual(["tools"]);
    expect(a.tools).toEqual([]);
    expect(a.commands.map((c) => c.id)).toEqual(["c1"]);
    expect(a.playbooks.map((p) => p.id)).toEqual(["p1"]);
    expect(a.skills.map((s) => s.id)).toEqual(["s1"]);
  });
});

describe("one stored image (files.image)", () => {
  it("keeps the file door's refusal kind", async () => {
    h.readable = { ok: false, status: 403, error: "not yours" };
    await expect(readFrameImage(viewer, FILE)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    h.readable = { ok: false, status: 404, error: "gone" };
    await expect(readFrameImage(viewer, FILE)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(h.downloads).toBe(0);
  });

  it("refuses an SVG or a stored size past the cap before reading its bytes", async () => {
    h.readable = file({ mimeType: "image/svg+xml" });
    await expect(readFrameImage(viewer, FILE)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    h.readable = file({ size: FILE_IMAGE_FRAME_MAX_BYTES + 1 });
    await expect(readFrameImage(viewer, FILE)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(h.downloads).toBe(0);
  });

  it("refuses bytes past the cap even when the stored size lied", async () => {
    h.readable = file({ size: 10 });
    h.bytes = Buffer.alloc(FILE_IMAGE_FRAME_MAX_BYTES + 1);
    await expect(readFrameImage(viewer, FILE)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("hands a larger one over when the frame makes it smaller itself, up to its own cap", async () => {
    h.readable = file({ size: FILE_IMAGE_FRAME_MAX_BYTES + 1 });
    await expect(readFrameImage(viewer, FILE, true)).resolves.toMatchObject({
      id: FILE,
    });
    h.readable = file({ size: FILE_IMAGE_FRAME_LARGE_MAX_BYTES + 1 });
    await expect(readFrameImage(viewer, FILE, true)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("answers a drawable image's bytes as base64", async () => {
    await expect(readFrameImage(viewer, FILE)).resolves.toEqual({
      id: FILE,
      mimeType: "image/png",
      size: 3,
      base64: Buffer.from([1, 2, 3]).toString("base64"),
    });
  });
});

describe("one stored video or sound (files.media)", () => {
  it("keeps the file door's refusal kind", async () => {
    h.readable = { ok: false, status: 403, error: "not yours" };
    await expect(readFrameMedia(viewer, FILE)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    h.readable = { ok: false, status: 404, error: "gone" };
    await expect(readFrameMedia(viewer, FILE)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses a deleted file, a type a frame does not play, and one past the cap", async () => {
    h.readable = file({ mimeType: "video/mp4", deletedAt: new Date() });
    await expect(readFrameMedia(viewer, FILE)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const mimeType of [
      "image/svg+xml",
      "text/html",
      "video/quicktime",
      null,
    ]) {
      h.readable = file({ mimeType });
      await expect(readFrameMedia(viewer, FILE)).rejects.toMatchObject({
        code: "BAD_REQUEST",
      });
    }
    h.readable = file({
      mimeType: "video/mp4",
      size: FILE_MEDIA_FRAME_MAX_BYTES + 1,
    });
    await expect(readFrameMedia(viewer, FILE)).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });

  it("answers the type and size alone: no address, no bytes read", async () => {
    h.downloads = 0;
    h.readable = file({ mimeType: "video/mp4; codecs=avc1", size: 12 });
    await expect(readFrameMedia(viewer, FILE)).resolves.toEqual({
      id: FILE,
      mimeType: "video/mp4",
      size: 12,
    });
    expect(h.downloads).toBe(0);
  });
});
