/**
 * A notification names only what its reader may open: asked when it is sent
 * and when it is read again. On PGlite with the real access rules, the real
 * notification door and the real producers. Captured: the push transport and
 * the socket; the fact's delivery after the commit.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  pushes: [] as Array<{ userId?: string }>,
  sockets: [] as Array<{ event: string; userId?: string }>,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  dispatchOwed: async () => 0,
}));
vi.mock("../expo-push.js", () => ({
  sendExpoPush: async (push: { userId?: string }) => {
    h.pushes.push(push);
    return { sent: 1, revoked: 0, failed: 0 };
  },
}));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: (e: { event: string; userId?: string }) => {
    h.sockets.push(e);
  },
}));

import { db, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { notifCenterRouter } from "../../routers/notif-center.js";
import { notifyAutomationBroken } from "../../services/automations/scan-broken-automations.js";
import { resolveDecisionArms } from "../../services/focus-sessions/decision-arms.js";
import { notifyHumanMentions } from "../../services/messaging/notify-room-post.js";
import { askOwnerLoopStopped } from "../../services/tracks/goal-loop.js";
import { NotificationService } from "../NotificationService.js";
import { NO_LONGER_OPEN } from "../subject-access.js";

const HOST = randomUUID();
const READER = randomUUID();
const OUTSIDE = randomUUID();
const GUEST = randomUUID();
const WS = randomUUID();
/** Another space READER and OUTSIDE share: each takes part in the pod. */
const ELSEWHERE = randomUUID();
const PROJECT = randomUUID();

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
): Promise<T[]> => (await h.client!.query<T>(sql, params)).rows;

const join = (person: string, space = WS) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role) values (gen_random_uuid(), $1, $2, 'editor')`,
    [space, person]
  );
const leave = (person: string) =>
  q(`delete from workspace_members where user_id = $1 and workspace_id = $2`, [
    person,
    WS,
  ]);

type Row = { id: string; user_id: string; title: string; body: string };
const rowsOf = (type: string) =>
  q<Row>(`select * from notifications where type = $1`, [type]);
const listOf = async (userId: string) =>
  (
    await notifCenterRouter
      .createCaller({ db, authenticated: true, userId } as never)
      .list({ status: "all" })
  ).notifications;

async function room(...seats: string[]): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, title, channel_type, status) values ($1, $2, $3, 'Plans', 'group', 'active')`,
    [id, HOST, WS]
  );
  for (const person of seats)
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind) values (gen_random_uuid(), $1, $2, 'human')`,
      [id, person]
    );
  return id;
}

async function goalOf(owner: string) {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Ship it', 'active')`,
    [id, PROJECT, owner]
  );
  return { id, name: "Ship it", userId: owner };
}

const stopOf = (goal: { id: string; name: string; userId: string }) =>
  askOwnerLoopStopped(
    goal,
    WS,
    [{ key: "c1", sessionIds: [randomUUID()] }] as never,
    []
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    [HOST, "Hana"],
    [READER, "Rita"],
    [OUTSIDE, "Omar"],
    [GUEST, "Gus"],
  ])
    await q(
      `insert into users (id, email, name, user_type, timezone) values ($1, $2, $3, 'human', 'UTC')`,
      [id, `${name}@x.test`, name]
    );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'Space', '{}'::jsonb)`,
    [WS, HOST]
  );
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, $3, 'Project', 'active')`,
    [PROJECT, HOST, WS]
  );
  const other = randomUUID();
  await q(
    `insert into projects (id, user_id, name, status) values ($1, $2, 'Other', 'active')`,
    [other, HOST]
  );
  await q(
    `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, 'guest')`,
    [other, GUEST]
  );
}, 120_000);

beforeEach(async () => {
  h.pushes.length = 0;
  h.sockets.length = 0;
  await q(`delete from notifications`);
  await q(`delete from workspace_members`);
  await join(HOST);
  await join(READER);
  for (const person of [READER, OUTSIDE]) await join(person, ELSEWHERE);
});

describe("a notification is sent to who may open what it is about", () => {
  it("a mention reaches a reader of the room and nobody else", async () => {
    const channelId = await room(READER, GUEST);
    await notifyHumanMentions({
      channelId,
      content: "@rita @gus the plan moved",
      senderUserId: HOST,
      messageId: randomUUID(),
    });
    expect((await rowsOf("chat.mention")).map((r) => r.user_id)).toEqual([
      READER,
    ]);
    expect(h.sockets.map((s) => s.userId)).toEqual([READER]);
    expect(h.pushes.every((p) => p.userId === READER)).toBe(true);
  });

  it("the choice made on a decision is told to who reads the decision", async () => {
    const decision = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, status, status_category, properties, system_data)
       values ($1, $2, $3, 'decision', 'Exit path', 'accepted', 'done', '{"chosenOption":"sell"}'::jsonb, '{}'::jsonb)`,
      [decision, HOST, WS]
    );
    for (const person of [READER, OUTSIDE]) {
      const step = randomUUID();
      await q(
        `insert into focus_sessions (id, user_id, goal, title, status, created_at, updated_at) values ($1, $2, 'Step', 'Step', 'forming', now(), now())`,
        [step, person]
      );
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
         values (gen_random_uuid(), 'session', $1, 'entity', $2, 'blocked_by', '{"option":"raise"}'::jsonb, now())`,
        [step, decision]
      );
    }
    await resolveDecisionArms(decision);
    expect(
      (await rowsOf("session.arm_unmatched")).map((r) => r.user_id)
    ).toEqual([READER]);

    await leave(READER);
    expect(await listOf(READER)).toMatchObject([
      { type: "session.arm_unmatched", title: NO_LONGER_OPEN, body: "" },
    ]);
  });

  it("a goal's notice reaches its owner while they read the goal", async () => {
    await stopOf(await goalOf(READER));
    await stopOf(await goalOf(OUTSIDE));
    expect((await rowsOf("track.loop_stopped")).map((r) => r.user_id)).toEqual([
      READER,
    ]);
  });

  it("a request to end a goal is told to who reads the goal", async () => {
    for (const person of [READER, OUTSIDE]) {
      const goal = await goalOf(person);
      const request = randomUUID();
      await q(
        `insert into proposals (id, workspace_id, target_type, target_id, status) values ($1, $2, 'track', $3, 'pending')`,
        [request, WS, goal.id]
      );
      await NotificationService.create({
        type: "track.close_proposed",
        userId: person,
        workspaceId: WS,
        sourceType: "proposal",
        sourceId: request,
        groupKey: `track-end:${request}`,
        data: { trackName: goal.name },
      });
    }
    expect(
      (await rowsOf("track.close_proposed")).map((r) => r.user_id)
    ).toEqual([READER]);
  });

  it("a stopped automation is told to its space, its error to its owner", async () => {
    const id = randomUUID();
    await q(
      `insert into automations (id, workspace_id, created_by, name, status, error_message) values ($1, $2, $3, 'Digest', 'error', 'row 42 refused')`,
      [id, WS, READER]
    );
    expect(await notifyAutomationBroken(id, new Date(0))).toBe(true);
    const told = await rowsOf("automation.broken");
    expect(told.map((r) => r.user_id).sort()).toEqual([HOST, READER].sort());
    expect(told.find((r) => r.user_id === READER)!.body).toBe("row 42 refused");
    expect(told.find((r) => r.user_id === HOST)!.body).toBe(
      "The automation stopped with an error."
    );
  });

  it("the reader's own rights decide, not those of the request", async () => {
    const goal = await goalOf(READER);
    await runWithGrant({ scopes: [], clientId: null }, () => stopOf(goal));
    expect(await rowsOf("track.loop_stopped")).toHaveLength(1);
  });

  it("a read that fails sends nothing", async () => {
    const goal = await goalOf(READER);
    const read = vi
      .spyOn(db.query.projectTracks, "findMany")
      .mockRejectedValueOnce(new Error("connection dropped"));
    await stopOf(goal);
    expect(read).toHaveBeenCalled();
    read.mockRestore();
    expect(await rowsOf("track.loop_stopped")).toEqual([]);
    expect(h.sockets).toEqual([]);
    expect(h.pushes).toEqual([]);
  });

  it("a notice that names nothing is not sent", async () => {
    await NotificationService.create({
      type: "session.needs_you",
      userId: READER,
      workspaceId: WS,
      sourceType: "session",
      data: { sessionTitle: "A run", summary: "Decide" },
    });
    expect(await rowsOf("session.needs_you")).toEqual([]);
  });
});

describe("a stored notification follows its reader", () => {
  it("keeps its type and date, and says only that access ended", async () => {
    const channelId = await room(READER);
    await notifyHumanMentions({
      channelId,
      content: "@rita the plan moved",
      senderUserId: HOST,
      messageId: randomUUID(),
    });
    await NotificationService.create({
      type: "security.factor_changed",
      userId: READER,
      sourceType: "system",
      sourceId: randomUUID(),
      data: {},
    });
    const before = await listOf(READER);
    expect(before.map((n) => n.type).sort()).toEqual([
      "chat.mention",
      "security.factor_changed",
    ]);
    const mention = before.find((n) => n.type === "chat.mention")!;
    expect(mention.body).toContain("the plan moved");
    expect(mention.sourceId).toBe(channelId);

    await leave(READER);
    await q(`delete from channel_members where member_id = $1`, [READER]);
    const after = await listOf(READER);
    expect(after).toHaveLength(2);
    const now = after.find((n) => n.id === mention.id)!;
    expect(now).toMatchObject({
      type: "chat.mention",
      createdAt: mention.createdAt,
      title: NO_LONGER_OPEN,
      body: "",
      sourceId: null,
      workspaceUrl: null,
      groupKey: null,
      actions: [],
    });
    expect(JSON.stringify(now)).not.toContain(channelId);
    // What is about no record reads as it did.
    expect(after.find((n) => n.id !== mention.id)).toEqual(
      before.find((n) => n.id !== mention.id)
    );
  });
});
