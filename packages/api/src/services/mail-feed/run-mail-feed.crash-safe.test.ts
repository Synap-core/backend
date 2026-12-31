/**
 * The mail feed posts each email once, whatever dies between a post and the
 * watermark: a message's id is its email's, and the watermark never passes an
 * email that was not posted.
 *
 * Real: `runMailFeed`. Faked: Gmail, the triage, the tool row, and the message
 * writer, as a store that keeps one row per id (the real one's `ON CONFLICT DO
 * NOTHING`, proven in message-insert-fact-owed.pglite.test.ts).
 *
 * NEGATIVE CONTROL: drop `id:` from the post and "the watermark is lost"
 * fails; use `maxTimestamp(surviving)` as the watermark and "one email that
 * cannot be posted" fails.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const h = vi.hoisted(() => ({
  emails: [] as Array<{ id: string; from: string; date?: string }>,
  watermark: undefined as number | undefined,
  loseWatermark: false,
  refusedId: null as string | null,
  triageSilent: false,
  messages: new Map<string, string>(),
  /** The account holds no conversation: posts go out and are kept nowhere. */
  notKept: false,
  sent: [] as string[],
}));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal as () => Promise<object>, {
    db: {
      update: () => ({
        set: (v: { metadata: { queryChunks: unknown[] } }) => ({
          where: async () => {
            if (h.loseWatermark) throw new Error("died before the watermark");
            h.watermark = v.metadata.queryChunks.find(
              (c): c is number => typeof c === "number"
            );
          },
        }),
      }),
    },
    ownExternalChannel: async () =>
      h.notKept ? null : { channelId: "ch-1", created: false },
    mirrorMessageToBoundExternal: async (m: { content: string }) => {
      const id = /#all\/([^)]+)\)/.exec(m.content)?.[1] ?? "suggestion";
      if (id === h.refusedId) throw new Error("cannot be sent");
      h.sent.push(id);
      return { mirrored: true };
    },
    insertChannelMessage: async (m: {
      id?: string;
      metadata: { gmailId?: string };
    }) => {
      const gmailId = m.metadata.gmailId ?? "suggestion";
      if (gmailId === h.refusedId) throw new Error("cannot be written");
      const id = m.id ?? `random-${h.messages.size}`;
      const inserted = !h.messages.has(id);
      if (inserted) h.messages.set(id, gmailId);
      return { messageId: id, mirrored: inserted, inserted };
    },
  })
);
vi.mock("../tools/resolve-tool.js", () => ({
  resolveTool: async () => ({
    id: "tool-1",
    createdBy: "owner-1",
    workspaceId: null,
    metadata: {
      discord: {
        mailFeed: {
          enabled: true,
          channelId: "discord-1",
          lastProcessedMs: h.watermark,
        },
      },
    },
  }),
}));
vi.mock("../capabilities/execute-capability.js", () => ({
  executeCapability: async () => ({
    kind: "run",
    result: { results: h.emails },
  }),
}));
vi.mock("../connection-health/notify-connector-unhealthy.js", () => ({
  notifyConnectorUnhealthy: vi.fn(),
  isConnectionAuthError: () => false,
  capErrorMessage: () => undefined,
  resolveNoticeChannelId: () => undefined,
}));
vi.mock("../channels/channel-origin.js", () => ({
  recordChannelOrigin: vi.fn(),
}));
vi.mock("./triage.js", () => ({
  triageEmails: async (emails: Array<{ id: string }>) =>
    h.triageSilent
      ? []
      : emails.map((e) => ({
          id: e.id,
          relevant: true,
          category: "lead",
          summary: "s",
          suggestedAction: "",
        })),
}));

import { runMailFeed } from "./run-mail-feed.js";

const at = (hour: number) =>
  new Date(Date.UTC(2026, 11, 1, hour)).toUTCString();
const posted = () => [...h.messages.values()].sort();

beforeEach(() => {
  h.emails = [
    { id: "m1", from: "a@x.test", date: at(1) },
    { id: "m2", from: "b@x.test", date: at(2) },
    { id: "m3", from: "c@x.test", date: at(3) },
  ];
  h.watermark = undefined;
  h.loseWatermark = false;
  h.refusedId = null;
  h.triageSilent = false;
  h.messages.clear();
  h.notKept = false;
  h.sent = [];
});

describe("the mail feed posts each email once", () => {
  it("the watermark is lost after the posts: the next run posts nothing again", async () => {
    h.loseWatermark = true;
    expect(await runMailFeed()).toMatchObject({ posted: 3 });
    h.loseWatermark = false;
    expect(await runMailFeed()).toMatchObject({ posted: 0 });
    expect(posted()).toEqual(["m1", "m2", "m3"]);
    expect(h.watermark).toBe(Date.parse(at(3)));
  });

  it("one email that cannot be posted stops no other, and is tried again", async () => {
    h.refusedId = "m2";
    expect(await runMailFeed()).toMatchObject({ posted: 2 });
    expect(posted()).toEqual(["m1", "m3"]);
    expect(h.watermark).toBeLessThan(Date.parse(at(2)));

    h.refusedId = null;
    expect(await runMailFeed()).toMatchObject({ posted: 1 });
    expect(posted()).toEqual(["m1", "m2", "m3"]);
    expect(h.watermark).toBe(Date.parse(at(3)));
  });

  it("an email with no readable date is posted once, not at every run", async () => {
    h.emails = [{ id: "undated", from: "a@x.test" }];
    await runMailFeed();
    await runMailFeed();
    expect(posted()).toEqual(["undated"]);
  });

  it("a triage that answers nothing passes no email", async () => {
    h.triageSilent = true;
    expect(await runMailFeed()).toMatchObject({ reason: "triage_empty" });
    expect(h.watermark).toBeUndefined();
    h.triageSilent = false;
    expect(await runMailFeed()).toMatchObject({ posted: 3 });
  });

  it("kept nowhere: an email that cannot go out is passed, and none is sent twice", async () => {
    h.notKept = true;
    h.refusedId = "m2";
    expect(await runMailFeed()).toMatchObject({ posted: 2, kept: false });
    h.refusedId = null;
    // Nothing new to post: the run never reaches the channel, so it says
    // nothing about keeping.
    expect(await runMailFeed()).toMatchObject({ processed: 0, posted: 0 });
    expect(h.sent.filter((id) => id !== "suggestion").sort()).toEqual([
      "m1",
      "m3",
    ]);
    expect(h.watermark).toBe(Date.parse(at(3)));
  });
});
