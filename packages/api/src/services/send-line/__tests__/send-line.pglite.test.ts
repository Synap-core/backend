/**
 * Send a line (`services/send-line`) through the REAL `sendLine` router and the
 * REAL `channels.sendMessage` path, on PGlite (every Drizzle table, derived).
 *
 * Stubbed, and why: the model (a client that FAILS the run if it is ever
 * called: a line starts no model turn), the governance ladder (setSessionHold),
 * the message-fact outbox and realtime fan-out (their own suites), the view
 * trust read, the IS wake (`triggerAutoRespond`, captured).
 *
 * NOT covered: `woken` end to end (a pod-run agent on a roster); it is pinned
 * through `deliveryOf`. A commitment declared on a slot's ask is not driven
 * here, only an approval card (`confirmationId`).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  modelCalls: 0,
  triggers: [] as Array<Record<string, unknown>>,
  viewTrusted: true,
  failAfterStore: false,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const pg = drizzle(client, { schema: schema as never });
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    eventRepository: { append: async () => undefined },
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
    agentOverridesForTurn: async () => undefined,
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { captureOwedFacts } = await import("../../../__tests__/owed-facts.js");
  return {
    ...actual,
    ...captureOwedFacts(actual, () => undefined),
    dispatchOwed: async () => 0,
  };
});
vi.mock("../../../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));
vi.mock("../../messaging/notify-room-post.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  notifyRoomPost: async () => undefined,
  notifyHumanMentions: async () => undefined,
}));
vi.mock("../../../notifications/expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 1, revoked: 0, failed: 0 }),
}));
vi.mock(
  "../../../utils/chat-realtime-broadcast.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    // The first thing the send path does once the words are stored.
    emitChatEvent: () => {
      if (h.failAfterStore) throw new Error("late failure");
    },
  })
);
vi.mock("../../../utils/domain-event-bridge.js", () => ({
  emitHubRealtimeEvent: () => undefined,
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));
vi.mock("../../../utils/trigger-auto-respond.js", () => ({
  triggerAutoRespond: async (p: Record<string, unknown>) => {
    h.triggers.push(p);
    return true;
  },
}));
vi.mock("../../../utils/intelligence-routing.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => {
    h.modelCalls++;
    throw new Error("a line must start no model turn");
  },
}));
vi.mock("../../view-trust-service.js", () => ({
  resolveViewTrust: async () => ({ trusted: h.viewTrusted }),
}));

import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { TRPCError } from "@trpc/server";
import { sendLineRouter } from "../../../routers/send-line.js";
import { channelsRouter } from "../../../routers/channels.js";
import { rememberAskRoom } from "../../focus-sessions/ask-session.js";
import { setSessionHold } from "../../focus-sessions/object-hold.js";
import { recordOwnerRoomReply } from "../../focus-sessions/session-answer.js";
import { SEND_LINE_KINDS, deliveryOf } from "../send-line.js";
import { readRoomRecord } from "../../messaging/room-record.js";
import { OBJECT_ROOM_LENS_KEY } from "@synap/database/channel-visibility";
import { SEND_LINE_TARGET_KINDS } from "@synap-core/types/cell-bridge";

const OWNER = "user-1";
const STRANGER = "user-2";
const AGENT = "agent-1";
const LABEL = "Which account";

const q = async <T>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const caller = (extra: Record<string, unknown> = {}, userId = OWNER) =>
  sendLineRouter.createCaller({
    userId,
    authenticated: true,
    ...extra,
  } as never);

async function goal(owner = OWNER) {
  const projectId = randomUUID();
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, name, status) values ($1, $2, 'P', 'active')`,
    [projectId, owner]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Launch', 'active')`,
    [id, projectId, owner]
  );
  return { type: "track" as const, id };
}

/** An active session with its own room and one slot the person owes. */
async function session(owner = OWNER) {
  const id = randomUUID();
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, scope, status, title, context_object_type, context_object_id)
     values ($1, $2, 'group', 'pod', 'active', 'own', 'focus_session', $3)`,
    [channelId, owner, id]
  );
  const slots = [
    {
      kind: "document",
      label: LABEL,
      owner: "human",
      blockedReason: "decision",
      why: "EU or US?",
      owedSince: "2026-12-01T09:00:00.000Z",
      unblocks: "The switch-over",
    },
  ];
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, channel_id, expected_outputs, metadata, criteria)
     values ($1, $2, 'Launch it', 'Lead', 'active', $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb)`,
    [id, owner, channelId, JSON.stringify(slots)]
  );
  return { id, channelId };
}

/** The goal with a session in charge: returns the goal's room. */
async function heldGoal() {
  const g = await goal();
  const s = await session();
  const held = await setSessionHold({
    sessionId: s.id,
    userId: OWNER,
    holds: g,
  });
  expect(held.status).toBe("held");
  const [room] = await q<{ id: string }>(
    `select id from channels where context_object_type = 'track' and context_object_id = $1`,
    [g.id]
  );
  return { g, s, roomId: room!.id };
}

/** An agent's open question in a room. */
async function question(
  channelId: string,
  roomPost: Record<string, unknown>
): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into messages (id, channel_id, role, author_type, content, metadata, routed_teammate_id, user_id, hash, previous_hash, timestamp)
     values ($1, $2, 'assistant', 'ai_agent', 'EU or US?', $3::jsonb, $4, $5, $6, '', now())`,
    [
      id,
      channelId,
      JSON.stringify({ roomPost: { kind: "question", ...roomPost } }),
      AGENT,
      OWNER,
      `hash-${id}`,
    ]
  );
  // As the real post does for a question filed on a session that is not the
  // room's own: without it the room's card never follows the slot.
  if (typeof roomPost.askSessionId === "string") {
    await rememberAskRoom(roomPost.askSessionId, channelId);
  }
  return id;
}

const count = async (table: string) =>
  Number((await q<{ n: string }>(`select count(*) n from ${table}`))[0]!.n);
const stored = async () => ({
  messages: await count("messages"),
  channels: await count("channels"),
});
const roomPostOf = async (id: string) =>
  (
    await q<{ metadata: { roomPost?: Record<string, unknown> } }>(
      `select metadata from messages where id = $1`,
      [id]
    )
  )[0]!.metadata.roomPost!;
const slotOf = async (sessionId: string) =>
  (
    await q<{ expected_outputs: Array<Record<string, unknown>> }>(
      `select expected_outputs from focus_sessions where id = $1`,
      [sessionId]
    )
  )[0]!.expected_outputs.find((s) => s.label === LABEL)!;

const rejects = async (
  p: Promise<unknown>,
  code: string,
  reasonCode?: string
) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e
  );
  expect(err).toBeInstanceOf(TRPCError);
  expect((err as TRPCError).code).toBe(code);
  if (reasonCode) {
    expect(
      ((err as TRPCError).cause as { reasonCode?: string }).reasonCode
    ).toBe(reasonCode);
  }
};

const send = (
  target: { kind: "track" | "session" | "entity" | "document"; id: string },
  extra: {
    answering?: string | null;
    text?: string;
    clientRequestId?: string;
  } = {},
  ctx: Record<string, unknown> = {}
) =>
  caller(ctx).send({
    target,
    text: extra.text ?? "The EU one.",
    clientRequestId: extra.clientRequestId ?? randomUUID(),
    answering: extra.answering ?? null,
  });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(
    `create unique index on chat_turns (user_id, request_id)`
  );
  await q(
    `insert into users (id, email, name) values ($1, 'a@example.test', 'A'), ($2, 'b@example.test', 'B'), ($3, 'c@example.test', 'C')`,
    [OWNER, STRANGER, AGENT]
  );
});

describe("the frame contract's targets (frame contract 72)", () => {
  it("are the service's own kinds, in order: the bar names no kind the door refuses", () => {
    expect([...SEND_LINE_TARGET_KINDS]).toEqual([...SEND_LINE_KINDS]);
  });
});

describe("preview", () => {
  it("writes nothing and creates no room for a goal nobody has spoken in", async () => {
    const g = await goal();
    const before = await stored();
    const p = await caller().preview({ target: { kind: "track", id: g.id } });
    expect(p).toMatchObject({
      name: "Launch",
      conversationId: null,
      holder: null,
      question: null,
      audience: { kind: "object_readers", objectKind: "track" },
    });
    expect(await stored()).toEqual(before);
  });

  it("names the holder and its session title, and the session's own audience", async () => {
    const { g, s } = await heldGoal();
    const p = await caller().preview({ target: { kind: "track", id: g.id } });
    expect(p.conversationId).not.toBeNull();
    expect(p.holder).toMatchObject({
      kind: "session",
      sessionId: s.id,
      title: "Lead",
      seenRecently: false,
    });
    const own = await caller().preview({
      target: { kind: "session", id: s.id },
    });
    expect(own.audience).toEqual({ kind: "session_room", sessionId: s.id });
  });

  it("says only that somebody is in charge when the caller may not read the session", async () => {
    const g = await goal();
    const theirs = await session(STRANGER);
    const roomId = randomUUID();
    await q(
      `insert into channels (id, user_id, channel_type, scope, status, title, context_object_type, context_object_id, metadata)
       values ($1, $2, 'group', 'pod', 'active', 'g', 'track', $3, $4::jsonb)`,
      [
        roomId,
        OWNER,
        g.id,
        JSON.stringify({
          holder: { sessionId: theirs.id, since: new Date().toISOString() },
        }),
      ]
    );
    const p = await caller().preview({ target: { kind: "track", id: g.id } });
    expect(p.holder).toEqual({ kind: "somebody" });
  });

  it("shows the question an agent in charge filed on ITS session, in the goal's room", async () => {
    const { g, s, roomId } = await heldGoal();
    const qid = await question(roomId, {
      slotLabel: LABEL,
      askSessionId: s.id,
    });
    const p = await caller().preview({ target: { kind: "track", id: g.id } });
    expect(p.question).toMatchObject({
      id: qid,
      text: "EU or US?",
      kind: "question",
    });
  });

  it("an unreadable target answers NOT_FOUND, like a missing one", async () => {
    const theirs = await goal(STRANGER);
    await rejects(
      caller().preview({ target: { kind: "track", id: theirs.id } }),
      "NOT_FOUND"
    );
    await rejects(
      caller().preview({ target: { kind: "track", id: randomUUID() } }),
      "NOT_FOUND"
    );
    const theirSession = await session(STRANGER);
    await rejects(
      caller().preview({ target: { kind: "session", id: theirSession.id } }),
      "NOT_FOUND"
    );
  });
});

describe("send", () => {
  it("beside an open question leaves the question message AND the session's slot open", async () => {
    const { g, s, roomId } = await heldGoal();
    const qid = await question(roomId, {
      slotLabel: LABEL,
      askSessionId: s.id,
    });

    const sent = await send({ kind: "track", id: g.id }, { answering: null });

    expect(sent.conversationId).toBe(roomId);
    expect(await roomPostOf(qid)).not.toHaveProperty("answer");
    expect(await slotOf(s.id)).not.toHaveProperty("answer");
    const [m] = await q<{ content: string; channel_id: string }>(
      `select content, channel_id from messages where id = $1`,
      [sent.messageId]
    );
    expect(m).toMatchObject({ content: "The EU one.", channel_id: roomId });
    expect(sent.delivery).not.toBe("answered");
    expect(h.modelCalls).toBe(0);
  });

  it("answering the open question answers it, on the agent's session", async () => {
    const { g, s, roomId } = await heldGoal();
    const qid = await question(roomId, {
      slotLabel: LABEL,
      askSessionId: s.id,
    });

    const sent = await send({ kind: "track", id: g.id }, { answering: qid });

    expect(sent.delivery).toBe("answered");
    expect(await roomPostOf(qid)).toHaveProperty("answer");
    expect(await slotOf(s.id)).toHaveProperty("answer");
  });

  it("answering a question that is not the open one stores nothing", async () => {
    const { g, roomId, s } = await heldGoal();
    const old = await question(roomId, {
      slotLabel: LABEL,
      askSessionId: s.id,
    });
    await q(
      `update messages set metadata = jsonb_set(metadata, '{roomPost,answer}', '{"messageId":"x","answeredBy":"u","answeredAt":"2026-12-01T00:00:00Z","text":"t"}') where id = $1`,
      [old]
    );
    const before = await stored();
    await rejects(
      send({ kind: "track", id: g.id }, { answering: old }),
      "CONFLICT",
      "SEND_LINE_QUESTION_NOT_OPEN"
    );
    await rejects(
      send({ kind: "track", id: g.id }, { answering: randomUUID() }),
      "CONFLICT",
      "SEND_LINE_QUESTION_NOT_OPEN"
    );
    expect(await stored()).toEqual(before);
  });

  it("an approval card is never answered through this door", async () => {
    const { g, roomId } = await heldGoal();
    const card = await question(roomId, { confirmationId: "call-1" });
    const before = await stored();
    await rejects(
      send({ kind: "track", id: g.id }, { answering: card }),
      "FORBIDDEN",
      "SEND_LINE_ANSWER_ON_CARD"
    );
    expect(await stored()).toEqual(before);
    // beside it is allowed, and leaves the card open
    await send({ kind: "track", id: g.id }, { answering: null });
    expect(await roomPostOf(card)).not.toHaveProperty("answer");
  });

  it("the same clientRequestId twice stores one message", async () => {
    const { g } = await heldGoal();
    const clientRequestId = randomUUID();
    const a = await send({ kind: "track", id: g.id }, { clientRequestId });
    const before = await stored();
    const b = await send({ kind: "track", id: g.id }, { clientRequestId });
    expect(b.messageId).toBe(a.messageId);
    expect(b.conversationId).toBe(a.conversationId);
    expect(await stored()).toEqual(before);
  });

  it("a failure AFTER the words were stored says they are kept, never an error; the retry stores nothing more", async () => {
    const { g } = await heldGoal();
    const clientRequestId = randomUUID();
    const before = await stored();
    h.failAfterStore = true;
    const sent = await send(
      { kind: "track", id: g.id },
      { clientRequestId }
    ).finally(() => {
      h.failAfterStore = false;
    });
    expect(sent.delivery).toBe("unknown");
    expect((await stored()).messages).toBe(before.messages + 1);
    const again = await send({ kind: "track", id: g.id }, { clientRequestId });
    expect(again.messageId).toBe(sent.messageId);
    expect((await stored()).messages).toBe(before.messages + 1);
  });

  it("a retry of an answering send is not refused as stale", async () => {
    const { g, s, roomId } = await heldGoal();
    const qid = await question(roomId, {
      slotLabel: LABEL,
      askSessionId: s.id,
    });
    const clientRequestId = randomUUID();
    const a = await send(
      { kind: "track", id: g.id },
      { answering: qid, clientRequestId }
    );
    const b = await send(
      { kind: "track", id: g.id },
      { answering: qid, clientRequestId }
    );
    expect(b.messageId).toBe(a.messageId);
  });

  it("makes the goal's room on the first line, and keeps the words with no model", async () => {
    const g = await goal();
    const sent = await send({ kind: "track", id: g.id });
    expect(sent.conversationId).toBeTruthy();
    expect(sent.delivery).toBe("nobody_to_wake");
    expect(h.modelCalls).toBe(0);
  });

  it("delivered when a runner of the session in charge is live; nobody_to_wake when not", async () => {
    const { g, s } = await heldGoal();
    expect((await send({ kind: "track", id: g.id })).delivery).toBe(
      "nobody_to_wake"
    );
    await q(
      `insert into session_runners (session_id, client_key, user_id, harness, conversation_id, last_seen_at, state)
       values ($1, 'key:k|conv:c', $2, 'claude-code', 'c', now(), 'busy')`,
      [s.id, OWNER]
    );
    expect((await send({ kind: "track", id: g.id })).delivery).toBe(
      "delivered"
    );
  });

  it("a session target sends into the session's own room", async () => {
    const s = await session();
    const sent = await send({ kind: "session", id: s.id });
    expect(sent.conversationId).toBe(s.channelId);
  });

  it("refuses an unreadable target as NOT_FOUND with nothing stored", async () => {
    const theirs = await goal(STRANGER);
    const before = await stored();
    await rejects(send({ kind: "track", id: theirs.id }), "NOT_FOUND");
    expect(await stored()).toEqual(before);
  });

  it("refuses an agent, an app's sign-in and an untrusted view, storing nothing", async () => {
    const g = await goal();
    const before = await stored();
    await rejects(
      send({ kind: "track", id: g.id }, {}, { agentUserId: AGENT }),
      "FORBIDDEN",
      "PERSON_ONLY"
    );
    await rejects(
      send({ kind: "track", id: g.id }, {}, { keyType: "app_person" }),
      "FORBIDDEN",
      "GRANT_DOOR_UNSUPPORTED"
    );
    h.viewTrusted = false;
    try {
      await rejects(
        caller().send({
          target: { kind: "track", id: g.id },
          text: "hi",
          clientRequestId: randomUUID(),
          answering: null,
          viewContext: { viewId: randomUUID() },
        }),
        "FORBIDDEN",
        "SEND_LINE_UNTRUSTED_VIEW"
      );
    } finally {
      h.viewTrusted = true;
    }
    expect(await stored()).toEqual(before);
  });
});

describe("the event a line emits names its record", () => {
  const PAGE_SPACE = randomUUID();
  const RECORD_SPACE = randomUUID();

  async function thing(space: string | null = RECORD_SPACE) {
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
       values ($1, $2, $3, 'project_part', 'Command Palette', '{}'::jsonb, '{}'::jsonb)`,
      [id, OWNER, space]
    );
    return { type: "entity" as const, id };
  }

  /** The fact owed with the newest message of a conversation. */
  async function owed(channelId: string) {
    const [row] = await q<{
      workspace_id: string | null;
      payload: {
        data: Record<string, unknown>;
        routeWorkspaceId?: string;
        podWideSubject?: boolean;
      };
    }>(
      `select o.workspace_id, o.payload from event_outbox o
        where o.type = 'channel_message.created.completed'
          and o.payload->'data'->>'channelId' = $1
        order by o.created_at desc limit 1`,
      [channelId]
    );
    return row!;
  }

  const lineTo = (
    target: { type: "entity" | "track" | "session"; id: string },
    extra: { answering?: string } = {}
  ) =>
    send({ kind: target.type, id: target.id }, extra, {
      workspaceId: PAGE_SPACE,
    });

  beforeAll(async () => {
    for (const space of [PAGE_SPACE, RECORD_SPACE]) {
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1, 'S', $2, '{}'::jsonb)`,
        [space, OWNER]
      );
      await q(
        `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'admin')`,
        [randomUUID(), space, OWNER]
      );
    }
  });

  it("by id and kind, with flags and no words, routed on the record's own space", async () => {
    const record = await thing();
    const sent = await lineTo(record);
    const fact = await owed(sent.conversationId);
    expect(fact.payload.data).toEqual({
      channelId: sent.conversationId,
      messageRole: "user",
      entityId: record.id,
      profileSlug: "project_part",
      entityWorkspaceId: RECORD_SPACE,
      sessionInCharge: false,
      fromLine: true,
      answersQuestion: false,
    });
    expect(fact.payload.routeWorkspaceId).toBe(RECORD_SPACE);
    // The read floor stays the page's.
    expect(fact.workspace_id).toBe(PAGE_SPACE);
  });

  it("a record in no space is matched across the sender's spaces", async () => {
    const record = await thing(null);
    const fact = await owed((await lineTo(record)).conversationId);
    expect(fact.payload.data.entityWorkspaceId).toBeNull();
    expect(fact.payload.podWideSubject).toBe(true);
    expect(fact.payload.routeWorkspaceId).toBeUndefined();
  });

  it("says a session is in charge, and that the line answers its question", async () => {
    const record = await thing();
    const s = await session();
    await setSessionHold({ sessionId: s.id, userId: OWNER, holds: record });
    const [room] = await q<{ id: string }>(
      `select id from channels where context_object_type = 'entity' and context_object_id = $1`,
      [record.id]
    );
    const asked = await question(room!.id, {
      askSessionId: s.id,
      slotLabel: LABEL,
    });
    await lineTo(record, { answering: asked });
    const { data } = (await owed(room!.id)).payload;
    expect([data.sessionInCharge, data.answersQuestion]).toEqual([true, true]);
  });

  it("says a post that is not a line is not one, and claims no answer for it", async () => {
    const record = await thing();
    const { conversationId } = await lineTo(record);
    // The plain send asks for a model (stubbed to fail) after the words and
    // their fact are stored.
    await channelsRouter
      .createCaller({ userId: OWNER, authenticated: true } as never)
      .sendMessage({ channelId: conversationId, content: "And this." })
      .catch(() => undefined);
    const { data } = (await owed(conversationId)).payload;
    expect([data.entityId, data.fromLine]).toEqual([record.id, false]);
    expect(data).not.toHaveProperty("answersQuestion");
  });

  it("names nothing outside a record's shared room", async () => {
    const record = await thing();
    const s = await session();
    const inSession = await lineTo({ type: "session", id: s.id });
    const bare = { channelId: inSession.conversationId, messageRole: "user" };
    expect((await owed(s.channelId)).payload.data).toEqual(bare);

    // A private thread about the record: readers of the record may not see it.
    const threadId = randomUUID();
    const row = {
      id: threadId,
      channelType: "thread" as never,
      contextObjectType: "entity" as never,
      contextObjectId: record.id,
      metadata: null,
    };
    expect(await readRoomRecord(row, OWNER)).toBeNull();
    // Nor a space's own room on it.
    expect(
      await readRoomRecord(
        {
          ...row,
          channelType: "group" as never,
          metadata: { [OBJECT_ROOM_LENS_KEY]: PAGE_SPACE } as never,
        },
        OWNER
      )
    ).toBeNull();
    // Nor for a sender who does not read the record.
    const shared = { ...row, channelType: "group" as never };
    expect(await readRoomRecord(shared, STRANGER)).toBeNull();
    expect((await readRoomRecord(shared, OWNER))?.entityId).toBe(record.id);
  });
});

describe("recordOwnerRoomReply, existing behaviour", () => {
  const userMessage = async (channelId: string) => {
    const mid = randomUUID();
    await q(
      `insert into messages (id, channel_id, role, content, user_id, hash, previous_hash, timestamp) values ($1, $2, 'user', 'EU', $3, $4, '', now())`,
      [mid, channelId, OWNER, `hash-${mid}`]
    );
    return mid;
  };

  it("with no `answering`, a reply answers the newest open question as before", async () => {
    const s = await session();
    const qid = await question(s.channelId, {});
    const r = await recordOwnerRoomReply({
      channelId: s.channelId,
      messageId: await userMessage(s.channelId),
      content: "EU",
      userId: OWNER,
      wake: false,
    });
    expect(r).toMatchObject({ status: "answered", questionId: qid });
    expect(await roomPostOf(qid)).toHaveProperty("answer");
  });

  it("with `answering: null` the same reply answers nothing and the question stays open", async () => {
    const s = await session();
    const qid = await question(s.channelId, {});
    const r = await recordOwnerRoomReply({
      channelId: s.channelId,
      messageId: await userMessage(s.channelId),
      content: "EU",
      userId: OWNER,
      wake: false,
      answering: null,
    });
    expect(r.status).toBe("no_open_question");
    expect(await roomPostOf(qid)).not.toHaveProperty("answer");
  });
});

describe("deliveryOf", () => {
  const none = { inCharge: false, seenRecently: false };
  it("maps what the owner-reply step did", () => {
    expect(deliveryOf({ reply: null, ...none })).toBe("unknown");
    expect(deliveryOf({ reply: { status: "failed" }, ...none })).toBe(
      "unknown"
    );
    expect(
      deliveryOf({
        reply: { status: "answered", questionId: "q", woke: true },
        ...none,
      })
    ).toBe("answered");
    expect(
      deliveryOf({
        reply: {
          status: "answered",
          questionId: "q",
          slot: "kept_owed",
          woke: true,
        },
        ...none,
      })
    ).toBe("woken");
    expect(
      deliveryOf({
        reply: {
          status: "answered",
          questionId: "q",
          slot: "kept_owed",
          woke: false,
        },
        ...none,
      })
    ).toBe("delivered");
    expect(
      deliveryOf({ reply: { status: "no_open_question", woke: true }, ...none })
    ).toBe("woken");
    // Woken moments ago (the wake window): somebody is there, so never
    // "nobody", even for a pod-run agent, which has no runner to be seen.
    expect(
      deliveryOf({ reply: { status: "no_open_question", held: true }, ...none })
    ).toBe("delivered");
    expect(
      deliveryOf({
        reply: { status: "no_open_question" },
        inCharge: true,
        seenRecently: true,
      })
    ).toBe("delivered");
    expect(
      deliveryOf({
        reply: { status: "no_open_question" },
        inCharge: true,
        seenRecently: false,
      })
    ).toBe("nobody_to_wake");
    expect(deliveryOf({ reply: { status: "no_open_question" }, ...none })).toBe(
      "nobody_to_wake"
    );
    expect(deliveryOf({ reply: { status: "no_session" }, ...none })).toBe(
      "nobody_to_wake"
    );
    expect(deliveryOf({ reply: { status: "not_owner" }, ...none })).toBe(
      "delivered"
    );
  });
});
