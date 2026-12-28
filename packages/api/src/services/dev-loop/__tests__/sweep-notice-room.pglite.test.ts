/**
 * ONE ROOM LINE PER PULL REQUEST: the unverified source's line is rewritten in
 * place by the verified verdict, never left beside it. The real notice door and
 * the real message writer, against PGlite; `messages` is what the room draws.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    close: () => Promise<void>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  return {
    ...actual,
    db: drizzle(client, {
      schema: {
        focusSessions: actual.focusSessions as never,
        channels: actual.channels as never,
        channelMembers: actual.channelMembers as never,
        messages: actual.messages as never,
        users: actual.users as never,
      },
    }),
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    oweEvent: async () => null,
    dispatchOwed: async () => undefined,
  };
});
vi.mock("../../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/channel-visibility.js", async () => {
  const { sql } = await import("drizzle-orm");
  return { channelVisibilityWhere: () => sql`true` };
});

import type { PgTable } from "drizzle-orm/pg-core";
import type { PullRequestEvent } from "@synap-core/types";
import {
  channelMembers,
  channels,
  focusSessions,
  messages,
  users,
} from "@synap/database";
import { pgliteTableDdl } from "../../../__tests__/pglite-ddl.js";
import type { MergeSweepOutcome } from "../merge-sweeper.js";
import { postSweepNotices } from "../sweep-notice.js";

const USER = "11111111-1111-4111-8111-111111111111";
const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

beforeAll(async () => {
  for (const t of [focusSessions, channels, channelMembers, messages, users]) {
    await h.client!.exec(pgliteTableDdl(t as unknown as PgTable));
  }
}, 120_000);
afterAll(async () => {
  await h.client?.close();
});

async function seedRoom() {
  const sessionId = randomUUID();
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, title) values ($1, $2, 'group', 'Ship')`,
    [channelId, USER]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, $2, 'Ship', 'active', $3)`,
    [sessionId, USER, channelId]
  );
  return { sessionId, channelId };
}

const room = (channelId: string) =>
  q<{ content: string }>(
    `select content from messages where channel_id = $1 order by timestamp`,
    [channelId]
  ).then((r) => r.rows.map((m) => m.content));

const event = (number = 2767) =>
  ({
    repo: "Synap-core/backend",
    number,
    url: `https://github.com/Synap-core/backend/pull/${number}`,
    base: "main",
    intoDefault: true,
  }) as PullRequestEvent;

const say = (
  sessionId: string,
  result: MergeSweepOutcome["result"],
  eventId: string,
  unverified = false,
  number = 2767
) =>
  postSweepNotices({
    kind: "merged",
    event: event(number),
    eventId,
    unverified,
    outcomes: [
      {
        sessionId,
        slotKey: `pr-backend-${number}`,
        via: "outcome_ref",
        result,
        ...(result === "proposed" ? { proposalId: "p-1" } : {}),
      },
    ],
  });

const RECORDED =
  'Synap-core/backend#2767 merged into main: the pod recorded "pr-backend-2767" as delivered.';

describe("a merge is one line in the room", () => {
  it("the verified verdict rewrites the unverified line in place", async () => {
    const { sessionId, channelId } = await seedRoom();
    await say(sessionId, "proposed", "ev-claim", true);
    expect(await room(channelId)).toEqual([
      expect.stringMatching(/^An unverified source says .*waiting for you/),
    ]);
    await say(sessionId, "completed", "ev-verified");
    expect(await room(channelId)).toEqual([RECORDED]);
    // A retried job, and a later copy that finds the slot settled: unchanged.
    await say(sessionId, "completed", "ev-verified");
    await say(sessionId, "already_settled", "ev-copy");
    expect(await room(channelId)).toEqual([RECORDED]);
  });

  it("a verified verdict alone posts one line", async () => {
    const { sessionId, channelId } = await seedRoom();
    await say(sessionId, "completed", "ev-verified");
    await say(sessionId, "completed", "ev-verified");
    expect(await room(channelId)).toEqual([RECORDED]);
  });

  it("settled by hand meanwhile: the line stops waiting for the person", async () => {
    const { sessionId, channelId } = await seedRoom();
    await say(sessionId, "proposed", "ev-claim", true);
    await say(sessionId, "already_settled", "ev-verified");
    expect(await room(channelId)).toEqual([
      'Synap-core/backend#2767 merged into main: "pr-backend-2767" was already settled.',
    ]);
  });

  it("nothing to say and no earlier line: nothing is posted", async () => {
    const { sessionId, channelId } = await seedRoom();
    await say(sessionId, "already_settled", "ev-verified");
    expect(await room(channelId)).toEqual([]);
  });

  it.each(["no_outcome", "not_default_base"] as const)(
    "an unverified %s line says who said it, and the verified one rewrites it",
    async (result) => {
      const { sessionId, channelId } = await seedRoom();
      await say(sessionId, result, "ev-claim", true);
      expect(await room(channelId)).toEqual([
        expect.stringMatching(
          /^An unverified source says .*the pod did not act on it\./
        ),
      ]);
      await say(sessionId, result, "ev-verified");
      const lines = await room(channelId);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Synap-core\/backend#2767 merged into main/);
    }
  );

  it("another PR's unverified line is left as it is", async () => {
    const { sessionId, channelId } = await seedRoom();
    await say(sessionId, "proposed", "ev-claim", true, 2768);
    await say(sessionId, "completed", "ev-verified");
    const lines = await room(channelId);
    expect(lines).toHaveLength(2);
    expect(lines.filter((l) => l.startsWith("An unverified"))).toHaveLength(1);
  });
});
