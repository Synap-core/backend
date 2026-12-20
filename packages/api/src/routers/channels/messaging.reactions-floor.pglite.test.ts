/**
 * A reaction is read and written only on a message the caller may read: the
 * REAL `chat.toggleReaction` / `chat.getChannelReactions` procedures on
 * PGlite with the real channel read rule (`channelVisibilityWhere`). Room
 * wave R1, frame contract 50: the room frame reads (`chat.reactions`) and
 * writes (`react-to-message`) through these doors, so the floor is theirs.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a stranger reacting on a message of a room they cannot read: NOT_FOUND,
 *    nothing written (rules out "any signed-in person reacts by id");
 *  - a stranger reading the reactions of that message: nothing (rules out
 *    "reactions of a hidden room leak by id"), while the owner reads them;
 *  - the owner reacts on their own room: added, then taken back;
 *  - a deleted message takes no reaction;
 *  - pin, edit and delete: a person who cannot read the room is NOT_FOUND
 *    even on a message they authored (rules out "being the author is
 *    enough once the room is closed to them"); the owner edits, pins and
 *    deletes their own; nobody edits another's message.
 *
 * Mocked: the tRPC auth middleware (ctx is handed in) and the owed-fact
 * outbox of an edit or a delete (`@synap/events`: the search re-index) and
 * the room's live broadcast (`emitChatEvent`).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

const holder = vi.hoisted(() => ({
  db: undefined as unknown,
  /** What the room's live broadcast was asked to send. */
  sent: [] as Array<{ event: string; data: Record<string, unknown> }>,
}));

vi.mock("../../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../trpc.js")>();
  return { ...actual, protectedProcedure: actual.t.procedure };
});
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: (o: { event: string; data: Record<string, unknown> }) => {
    holder.sent.push({ event: o.event, data: o.data });
  },
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  oweEvent: async () => ({ owed: true }),
  dispatchOwed: async () => undefined,
}));
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    // The PGlite db, built per test: a proxy reads it at call time.
    db: new Proxy(
      {},
      {
        get: (_t, key) => (holder.db as Record<string | symbol, unknown>)[key],
      }
    ),
  })
);

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import { router } from "../../trpc.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { messagingProcedures } from "./messaging.js";

let client: PGlite;
let room: string;
let message: string;
let deleted: string;
let strangers: string;

const caller = (userId: string) =>
  router({
    toggle: messagingProcedures.toggleReaction,
    reactions: messagingProcedures.getChannelReactions,
    pin: messagingProcedures.setMessagePinned,
    edit: messagingProcedures.updateMessage,
    remove: messagingProcedures.deleteMessage,
    removeFrom: messagingProcedures.deleteMessagesFrom,
    patchMeta: messagingProcedures.patchMessageMetadata,
  }).createCaller({ userId, authenticated: true, workspaceId: null } as never);

async function reactionRows(): Promise<number> {
  const { rows } = await client.query<{ n: number }>(
    `select count(*)::int as n from message_reactions`
  );
  return rows[0]!.n;
}

beforeEach(async () => {
  holder.sent = [];
  client = new PGlite();
  // Every table, derived from the schema (the channel read rule reads
  // several of them).
  await client.exec(pgliteAllTablesDdl());
  holder.db = drizzle(client, { schema });
  await client.exec(`
    insert into users (id, email, name, user_type) values
      ('owner', 'o@x', 'Olive', 'human'),
      ('stranger', 's@x', 'Sam', 'human');
  `);
  // The owner's own room: personal, nobody else a member.
  const { rows } = await client.query<{ id: string }>(
    `insert into channels (user_id, workspace_id, channel_type, scope, status, title)
     values ('owner', null, 'ai_thread', 'personal', 'active', 'Mine') returning id`
  );
  room = rows[0]!.id;
  await client.query(
    `insert into channel_members (channel_id, member_id, member_kind, role) values ($1, 'owner', 'human', 'owner')`,
    [room]
  );
  const m = await client.query<{ id: string }>(
    `insert into messages (channel_id, role, user_id, content) values ($1, 'user', 'owner', 'hi') returning id`,
    [room]
  );
  message = m.rows[0]!.id;
  const d = await client.query<{ id: string }>(
    `insert into messages (channel_id, role, user_id, content, deleted_at) values ($1, 'user', 'owner', 'gone', now()) returning id`,
    [room]
  );
  deleted = d.rows[0]!.id;
  // A message the stranger authored before the room was closed to them.
  const x = await client.query<{ id: string }>(
    `insert into messages (channel_id, role, user_id, content) values ($1, 'user', 'stranger', 'old') returning id`,
    [room]
  );
  strangers = x.rows[0]!.id;
});

async function contentOf(
  id: string
): Promise<{ content: string; deleted: boolean }> {
  const { rows } = await client.query<{ content: string; deleted_at: unknown }>(
    `select content, deleted_at from messages where id = $1`,
    [id]
  );
  return { content: rows[0]!.content, deleted: rows[0]!.deleted_at != null };
}

describe("a reaction is only on a message the caller may read", () => {
  it("the owner reacts on their own room: added, then taken back", async () => {
    await expect(
      caller("owner").toggle({ messageId: message, emoji: "👍" })
    ).resolves.toEqual({ action: "added" });
    await expect(
      caller("owner").reactions({ messageIds: [message] })
    ).resolves.toEqual({
      reactions: { [message]: [{ emoji: "👍", count: 1, reactedByMe: true }] },
    });
    await expect(
      caller("owner").toggle({ messageId: message, emoji: "👍" })
    ).resolves.toEqual({ action: "removed" });
  });

  it("a stranger reacting on a room they cannot read: NOT_FOUND, nothing written", async () => {
    await expect(
      caller("stranger").toggle({ messageId: message, emoji: "👍" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await reactionRows()).toBe(0);
  });

  it("a stranger reads none of that room's reactions; the owner reads them", async () => {
    await caller("owner").toggle({ messageId: message, emoji: "🎉" });
    await expect(
      caller("stranger").reactions({ messageIds: [message] })
    ).resolves.toEqual({ reactions: {} });
    const mine = await caller("owner").reactions({ messageIds: [message] });
    expect(Object.keys(mine.reactions)).toEqual([message]);
  });

  it("a deleted message takes no reaction", async () => {
    await expect(
      caller("owner").toggle({ messageId: deleted, emoji: "👍" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await reactionRows()).toBe(0);
  });
});

describe("pin, edit and delete only on a message of a room the caller reads", () => {
  it("a person who cannot read the room: NOT_FOUND, even as its author; nothing changed", async () => {
    await expect(
      caller("stranger").edit({ messageId: strangers, content: "new" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller("stranger").remove({ messageId: strangers })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      caller("stranger").pin({ messageId: message, pinned: true })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await contentOf(strangers)).toEqual({
      content: "old",
      deleted: false,
    });
  });

  it("the owner edits, pins and deletes their own; nobody edits another's", async () => {
    await caller("owner").edit({ messageId: message, content: "hello" });
    await caller("owner").pin({ messageId: message, pinned: true });
    await expect(
      caller("owner").edit({ messageId: strangers, content: "x" })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await caller("owner").remove({ messageId: message });
    expect(await contentOf(message)).toEqual({
      content: "hello",
      deleted: true,
    });
  });
});

/** The `chat:message:changed` the room's live readers were told, as `[messageId, change]`. */
const changes = () =>
  holder.sent
    .filter((e) => e.event === "chat:message:changed")
    .map((e) => [e.data.messageId, e.data.change]);

async function metadataOf(id: string): Promise<Record<string, unknown>> {
  const { rows } = await client.query<{ metadata: Record<string, unknown> }>(
    `select metadata from messages where id = $1`,
    [id]
  );
  return rows[0]!.metadata ?? {};
}

describe("a reaction with the state wanted (`on`) is idempotent (lane S)", () => {
  // The derived DDL emits no constraint: this door's dedup IS the table's
  // unique (message, person, emoji) (`message_reactions_unique`, baseline
  // schema), so the test adds it on purpose.
  beforeEach(async () => {
    await client.exec(
      `alter table message_reactions add constraint message_reactions_unique unique (message_id, user_id, emoji)`
    );
  });

  it("on twice is one reaction, off twice is none; the room hears only real changes", async () => {
    await expect(
      caller("owner").toggle({ messageId: message, emoji: "👍", on: true })
    ).resolves.toEqual({ action: "added" });
    await expect(
      caller("owner").toggle({ messageId: message, emoji: "👍", on: true })
    ).resolves.toEqual({ action: "added" });
    expect(await reactionRows()).toBe(1);
    await caller("owner").toggle({
      messageId: message,
      emoji: "👍",
      on: false,
    });
    await caller("owner").toggle({
      messageId: message,
      emoji: "👍",
      on: false,
    });
    expect(await reactionRows()).toBe(0);
    expect(changes()).toEqual([
      [message, "reaction"],
      [message, "reaction"],
    ]);
  });

  it("two adds sent together neither fail nor make two", async () => {
    const both = await Promise.all([
      caller("owner").toggle({ messageId: message, emoji: "🎉", on: true }),
      caller("owner").toggle({ messageId: message, emoji: "🎉", on: true }),
    ]);
    expect(both).toEqual([{ action: "added" }, { action: "added" }]);
    expect(await reactionRows()).toBe(1);
  });

  it("an add that meets a reaction already there (a race the read missed) does not fail", async () => {
    await client.query(
      `insert into message_reactions (message_id, user_id, emoji) values ($1, 'owner', '🚀')`,
      [message]
    );
    await expect(
      caller("owner").toggle({ messageId: message, emoji: "🚀", on: true })
    ).resolves.toEqual({ action: "added" });
    expect(await reactionRows()).toBe(1);
  });
});

describe("a pin writes its one key (lane S)", () => {
  it("keeps every other key of the message's metadata", async () => {
    await client.query(
      `update messages set metadata = '{"roomPost":{"kind":"question"}}'::jsonb where id = $1`,
      [message]
    );
    await caller("owner").pin({ messageId: message, pinned: true });
    expect(await metadataOf(message)).toEqual({
      roomPost: { kind: "question" },
      pinned: true,
    });
    await caller("owner").pin({ messageId: message, pinned: false });
    expect(await metadataOf(message)).toEqual({
      roomPost: { kind: "question" },
      pinned: false,
    });
  });

  it("a deleted message takes no pin", async () => {
    await expect(
      caller("owner").pin({ messageId: deleted, pinned: true })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("the owner's own writes on messages tell the room (lane S)", () => {
  it("deleting from a message tells each message it deleted", async () => {
    await caller("owner").removeFrom({
      channelId: room,
      fromMessageId: message,
    });
    const told = changes();
    expect(told).toContainEqual([message, "deleted"]);
    expect(told.every(([, c]) => c === "deleted")).toBe(true);
    // The message already deleted is not told again.
    expect(told.map(([id]) => id)).not.toContain(deleted);
  });

  it("a metadata patch tells the room the message changed", async () => {
    await caller("owner").patchMeta({
      channelId: room,
      messageId: message,
      metadata: { dismissed: true },
    });
    expect(changes()).toEqual([[message, "edited"]]);
  });
});
