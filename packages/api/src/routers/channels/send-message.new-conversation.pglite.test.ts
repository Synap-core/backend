/**
 * A NEW conversation through the REAL `channels.sendMessage` procedure, on
 * PGlite (frame contract 52, plan "one input, next" 336c184e, lane A1): a
 * person's question from ⌘K, sent with `newConversation` and no channel.
 *
 * What this proves, each row ruling out a wrong outcome:
 *  - the pod makes a room of its own for the question (a THREAD owned by the
 *    person, named by the question, answered by the default agent) and the
 *    turn stream's FIRST event, `start`, names it (rules out "the frame never
 *    learns where its question went");
 *  - each question is a new room (founder decision D1; rules out "every
 *    question appends to one thread");
 *  - on a page with no space the room is pod-wide, no space (decision D3;
 *    rules out "workspaceId is required", which refused it before);
 *  - with a space, the room is in that space, and only for a member;
 *  - the old default (no channel, no new conversation) still needs a space,
 *    and a send cannot both name a channel and start one.
 *
 * Driven up to the turn's start: the frames are read exactly as the turn door
 * reads them (`runWithChatTurnObserver` + `createChatTurnFrameSequencer`), and
 * the run stops right after `start` (the mention notifier throws a sentinel),
 * because everything past it is the model call, which this does not touch.
 *
 * Stubbed: the message facts' after-commit delivery, the realtime fan-out
 * (the in-process observer is kept: it IS the stream), the mention notifier,
 * the read-only (split-brain) probe.
 *
 * NOT covered: the HTTP door (`POST /api/chat/turns`) around the procedure
 * (it passes the same input schema through, `turn-door.ts`), and the model
 * turn itself (runtime, NEEDS-DOGFOOD).
 */

import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const STOP = "STOP_AFTER_TURN_START";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    // The message fact's after-commit delivery is not under test.
    dispatchMessageEvent: async () => undefined,
  };
});

vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
  dispatchOwed: async () => 0,
}));

// The realtime fan-out is not run; the sender's in-process observer (what the
// turn door streams) is.
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { notifyChatTurnObserver } =
    await import("../../utils/chat-turn-observer.js");
  return {
    ...actual,
    emitChatEvent: (options: Parameters<typeof notifyChatTurnObserver>[0]) =>
      notifyChatTurnObserver(options),
  };
});

vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

// Right after the turn's `start`: stop before the model call.
vi.mock(
  "../../services/messaging/notify-room-post.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    notifyHumanMentions: async () => {
      throw new Error(STOP);
    },
  })
);

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runWithChatTurnObserver } from "../../utils/chat-turn-observer.js";
import {
  createChatTurnFrameSequencer,
  type ChatTurnFrame,
} from "../../utils/chat-turn-sse.js";
import { channelsRouter } from "../channels.js";

const USER = "user-ask";
const STRANGER = "user-stranger";
const AGENT = randomUUID();
const SPACE = randomUUID();

type RoomRow = {
  id: string;
  user_id: string;
  workspace_id: string | null;
  channel_type: string;
  status: string;
  title: string | null;
  assigned_agent_id: string | null;
};

const caller = (userId = USER) =>
  channelsRouter.createCaller({ userId, authenticated: true } as never);

/** One send, read as the turn door streams it: its frames, in order. */
async function send(
  input: Parameters<ReturnType<typeof caller>["sendMessage"]>[0],
  userId = USER
): Promise<{ frames: ChatTurnFrame[]; error: unknown }> {
  const sequencer = createChatTurnFrameSequencer();
  const frames: ChatTurnFrame[] = [];
  let error: unknown = null;
  try {
    await runWithChatTurnObserver(
      (event) => {
        const frame = sequencer.fromBroadcast(event);
        if (frame) frames.push(frame);
      },
      () => caller(userId).sendMessage(input)
    );
  } catch (err) {
    error = err;
  }
  return { frames, error };
}

const room = async (id: string): Promise<RoomRow | undefined> =>
  (
    await h.client!.query<RoomRow>(
      `select id, user_id, workspace_id, channel_type, status, title, assigned_agent_id
         from channels where id = $1`,
      [id]
    )
  ).rows[0];

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.query(
    `insert into agents (id, name, agent_slug, active) values ($1, 'Synap AI', 'orchestrator', true)`,
    [AGENT]
  );
  await h.client!.query(
    `insert into workspaces (id, owner_id, name) values ($1, $2, 'Work')`,
    [SPACE, USER]
  );
  await h.client!.query(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner')`,
    [SPACE, USER]
  );
});

describe("sendMessage with newConversation (frame contract 52)", () => {
  it("on a page with no space: a pod-wide room of its own, and the stream's first event names it", async () => {
    const { frames, error } = await send({
      content: "What is due this week?\nAnd who owns it?",
      newConversation: true,
    });
    expect((error as Error | null)?.message).toBe(STOP);

    const first = frames[0];
    expect(first?.type).toBe("start");
    const made = await room(first!.channelId);
    expect(made).toEqual({
      id: first!.channelId,
      user_id: USER,
      workspace_id: null,
      channel_type: "thread",
      status: "active",
      title: "What is due this week?",
      assigned_agent_id: AGENT,
    });
    // The person's question landed in it.
    const { rows } = await h.client!.query<{ content: string }>(
      `select content from messages where channel_id = $1 and role = 'user'`,
      [first!.channelId]
    );
    expect(rows.map((r) => r.content)).toEqual([
      "What is due this week?\nAnd who owns it?",
    ]);
  });

  it("each question is a new room", async () => {
    const one = await send({
      content: "First question",
      newConversation: true,
    });
    const two = await send({
      content: "Second question",
      newConversation: true,
    });
    const a = one.frames[0]?.channelId;
    const b = two.frames[0]?.channelId;
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(a).not.toBe(b);
  });

  it("on a space's page: the room is in that space; a stranger to the space is refused", async () => {
    const { frames } = await send({
      content: "What changed here?",
      newConversation: true,
      workspaceId: SPACE,
    });
    expect((await room(frames[0]!.channelId))?.workspace_id).toBe(SPACE);

    const stranger = await send(
      { content: "Let me in", newConversation: true, workspaceId: SPACE },
      STRANGER
    );
    expect(stranger.frames).toEqual([]);
    expect((stranger.error as { code?: string }).code).toBe("FORBIDDEN");
  });

  it("the old default still needs a space, and a send never both names a channel and starts one", async () => {
    const noSpace = await send({ content: "Hello" });
    expect((noSpace.error as Error).message).toMatch(/workspaceId is required/);

    const both = await send({
      content: "Hello",
      newConversation: true,
      channelId: randomUUID(),
    });
    expect((both.error as { code?: string }).code).toBe("BAD_REQUEST");
    expect(both.frames).toEqual([]);
  });
});
