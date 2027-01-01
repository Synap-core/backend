/**
 * `answers`: a posted reply names the room messages it answers. On a real
 * Postgres (PGlite), through the real post door.
 *
 * Stubbed: the channel visibility predicate and who hears about a post (their
 * own suites), and the message fact outbox. NOT covered: the thread read's
 * projection of `answers` (`hub-protocol/context.ts`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = {
    ...actual,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});
vi.mock("../../utils/channel-visibility.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  channelVisibilityWhere: () => undefined,
}));
vi.mock("./notify-room-post.js", () => ({
  notifyRoomPost: async () => undefined,
}));

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { PgTable } from "drizzle-orm/pg-core";
import { focusSessions, channels, messages } from "@synap/database";
import { pgliteSchemaDdl } from "../../__tests__/pglite-ddl.js";
import { postChannelMessage } from "./post-message.js";

let client: PGlite;

beforeEach(async () => {
  client = new PGlite();
  await client.exec(
    pgliteSchemaDdl([focusSessions, channels, messages] as unknown as PgTable[])
  );
  holder.db = drizzle(client, {
    schema: { focusSessions, channels, messages },
  });
});

async function room(): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into channels (user_id, channel_type, scope, status, title, ai_reaction_mode)
     values ('user-1', 'group', 'pod', 'active', 'room', 'only_mentioned') returning id`
  );
  return rows[0]!.id;
}

const post = (channelId: string, answers?: string[]) =>
  postChannelMessage({
    channelId,
    content: "words",
    userId: "user-1",
    ...(answers ? { answers } : {}),
  });

async function storedAnswers(messageId: string): Promise<unknown> {
  const { rows } = await client.query<{ answers: unknown }>(
    `select metadata -> 'answers' as answers from messages where id = $1`,
    [messageId]
  );
  return rows[0]!.answers ?? null;
}

describe("answers", () => {
  it("stores the ids of this room's messages, with no warning", async () => {
    const channelId = await room();
    const asked = await post(channelId);
    const reply = await post(channelId, [asked.messageId]);
    expect(await storedAnswers(reply.messageId)).toEqual([asked.messageId]);
    expect(reply.warnings).toBeUndefined();
  });

  it("drops and names another room's id and a malformed one, and still posts", async () => {
    const channelId = await room();
    const here = await post(channelId);
    const elsewhere = await post(await room());
    const reply = await post(channelId, [
      here.messageId,
      elsewhere.messageId,
      "not-an-id",
    ]);
    expect(reply.success).toBe(true);
    expect(await storedAnswers(reply.messageId)).toEqual([here.messageId]);
    expect(reply.warnings).toEqual([
      expect.stringContaining(`${elsewhere.messageId}, not-an-id`),
    ]);
  });

  it("a post that answers nothing carries no answers key", async () => {
    const reply = await post(await room());
    expect(await storedAnswers(reply.messageId)).toBeNull();
  });
});
