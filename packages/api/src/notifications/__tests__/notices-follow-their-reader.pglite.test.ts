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
  const EventRepository = actual.EventRepository as new (
    sql: unknown
  ) => unknown;
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: new EventRepository({
      unsafe: async (text: string, params: unknown[]) =>
        (await h.client!.query(text, params)).rows,
    }),
  };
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

import { OpenAPIHono } from "@hono/zod-openapi";
import { db, runWithGrant } from "@synap/database";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import type {
  HubHono,
  HubVariables,
} from "../../routers/hub-protocol/rest/_shared.js";
import { registerEventsRoutes } from "../../routers/hub-protocol/rest/events.js";
import { registerNotificationsRoutes } from "../../routers/hub-protocol/rest/notifications.js";
import { notifCenterRouter } from "../../routers/notif-center.js";
import { subscriptionsRouter } from "../../routers/subscriptions.js";
import { notifyAutomationBroken } from "../../services/automations/scan-broken-automations.js";
import { resolveDecisionArms } from "../../services/focus-sessions/decision-arms.js";
import { notifyHumanMentions } from "../../services/messaging/notify-room-post.js";
import { askOwnerLoopStopped } from "../../services/tracks/goal-loop.js";
import { NotificationService } from "../NotificationService.js";
import {
  blockerEndedGroupKey,
  unblockGroupKey,
} from "../session-unblock-reactor.js";
import { NO_LONGER_OPEN } from "../subject-access.js";

const HOST = randomUUID();
const READER = randomUUID();
const OUTSIDE = randomUUID();
const GUEST = randomUUID();
/** Works for READER. */
const AGENT = randomUUID();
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

/** A Hub request of `userId`'s key, `linked` when it acts for a person. */
function hub(
  key: { userId: string; keyType: string; linked?: string },
  path: string,
  body: Record<string, unknown>
) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    c.set("userId", key.userId);
    c.set("apiKeyId", "key-test");
    c.set("keyType", key.keyType as never);
    if (key.linked) c.set("linkedUserId", key.linked);
    await next();
  });
  registerEventsRoutes(app);
  registerNotificationsRoutes(app);
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function sessionOf(person: string, title: string) {
  const id = randomUUID();
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, created_at, updated_at) values ($1, $2, $3, $4, 'forming', now(), now())`,
    [id, person, title, title]
  );
  return id;
}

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

async function goalOf(owner: string, project = PROJECT) {
  const id = randomUUID();
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'Ship it', 'active')`,
    [id, project, owner]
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
    `insert into users (id, email, name, user_type, created_by_user_id) values ($1, 'agent@x.test', 'Agent', 'agent', $2)`,
    [AGENT, READER]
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

  it("a waiting step's person hears of the choice; who reads the decision reads its name", async () => {
    const decision = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, status, status_category, properties, system_data)
       values ($1, $2, $3, 'decision', 'Exit path', 'accepted', 'done', '{"chosenOption":"sell"}'::jsonb, '{}'::jsonb)`,
      [decision, HOST, WS]
    );
    for (const person of [READER, OUTSIDE]) {
      await q(
        `insert into links (id, from_type, from_id, to_type, to_id, link_type, metadata, created_at)
         values (gen_random_uuid(), 'session', $1, 'entity', $2, 'blocked_by', '{"option":"raise"}'::jsonb, now())`,
        [await sessionOf(person, "Step"), decision]
      );
    }
    await resolveDecisionArms(decision);
    const told = await rowsOf("session.arm_unmatched");
    expect(told).toHaveLength(2);
    const to = (person: string) => told.find((r) => r.user_id === person)!;
    expect(to(READER).title).toBe('No step for "sell" on Exit path');
    expect(to(OUTSIDE).title).toBe("No step for the choice made on a decision");
    expect(to(OUTSIDE).body).toMatch(/^Step and the other branches wait/);
    expect(
      JSON.stringify(h.sockets.filter((e) => e.userId === OUTSIDE))
    ).not.toMatch(/Exit path|sell/);

    await leave(READER);
    const [now] = await listOf(READER);
    expect(now!.title).toBe("No step for the choice made on a decision");
    expect(now!.body).toBe(to(READER).body);
    expect(JSON.stringify(now)).not.toMatch(/Exit path|sell/);
  });

  it.each([
    "session.unblocked",
    "session.blocker_goal_ended",
    "track.blocker_ended",
  ])("%s names what was waited on to who may open it", async (type) => {
    const ended = await goalOf(HOST);
    for (const person of [READER, OUTSIDE]) {
      const own = randomUUID();
      await q(
        `insert into projects (id, user_id, name, status) values ($1, $2, 'Own', 'active')`,
        [own, person]
      );
      const waiting =
        type === "track.blocker_ended"
          ? (await goalOf(person, own)).id
          : await sessionOf(person, "Mine");
      await NotificationService.create({
        type,
        userId: person,
        sourceType: type === "track.blocker_ended" ? "track" : "session",
        sourceId: waiting,
        groupKey:
          type === "session.unblocked"
            ? unblockGroupKey(waiting, ended.id)
            : blockerEndedGroupKey(type, waiting, ended.id),
        data: {
          sessionTitle: "Mine",
          dependentTitle: "Mine",
          blockerTitle: "Merger talks",
          endedWord: "dropped",
          outcome: "it waits.",
        },
      });
    }
    const told = await rowsOf(type);
    expect(told).toHaveLength(2);
    const textTo = (person: string) => {
      const row = told.find((r) => r.user_id === person)!;
      return `${row.title} ${row.body}`;
    };
    expect(textTo(READER)).toContain("Merger talks");
    expect(textTo(OUTSIDE)).not.toContain("Merger talks");
    expect(textTo(OUTSIDE)).toContain("Mine");

    await leave(READER);
    const [now] = await listOf(READER);
    expect(now!.sourceId).not.toBeNull();
    expect(`${now!.title} ${now!.body}`).toContain("Mine");
    expect(JSON.stringify(now)).not.toMatch(
      new RegExp(`Merger talks|${ended.id}`)
    );
  });

  it.each([
    ["its person's key", { userId: READER, keyType: "user_pat" }],
    ["its agent's id", { userId: AGENT, keyType: "is_internal" }],
  ])(
    "a failed run reported under %s is told to its space, its error to its person",
    async (_name, key) => {
      const report = async (workspaceId: string | null) => {
        const res = await hub(key, "/agent-runs", {
          agentUserId: AGENT,
          agentType: "meta",
          latencyMs: 1,
          toolCount: 0,
          workspaceId,
          runStatus: "failed",
          errorMessage: "row 42 refused",
        });
        expect(res.status, await res.clone().text()).toBe(200);
      };
      const told = async () =>
        Object.fromEntries(
          (await rowsOf("agent.task_failed")).map((r) => [r.user_id, r.body])
        );
      await report(WS);
      expect(await told()).toEqual({
        [READER]: "row 42 refused",
        [HOST]: "The agent run failed.",
      });
      // In no space, its person alone.
      await q(`delete from notifications`);
      await report(null);
      expect(await told()).toEqual({ [READER]: "row 42 refused" });
    }
  );

  it("a notice an AI words goes to the person it works for", async () => {
    const say = (
      key: { userId: string; keyType: string; linked?: string },
      userId: string
    ) =>
      hub(key, "/notifications", {
        userId,
        workspaceId: WS,
        type: "ai.proactive.insight",
        data: { title: "Look", body: "at this" },
      });
    const forReader = {
      keyType: "is_internal",
      userId: READER,
      linked: READER,
    };
    expect((await say(forReader, HOST)).status).toBe(403);
    expect(
      (await say({ keyType: "system", userId: READER }, HOST)).status
    ).toBe(403);
    expect(await rowsOf("ai.proactive.insight")).toEqual([]);
    expect((await say(forReader, READER)).status).toBe(200);
    // The pod's own AI service, on nobody's behalf, names whose turn it runs.
    expect(
      (await say({ keyType: "is_internal", userId: "system" }, HOST)).status
    ).toBe(200);
    expect(
      (await rowsOf("ai.proactive.insight")).map((r) => r.user_id).sort()
    ).toEqual([HOST, READER].sort());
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
      title: "This is no longer available to you.",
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

  it.each([
    ["person", READER],
    ["agent", AGENT],
  ])(
    "a stored error of a run kept under its %s's id is read by whose it is, the others read that it failed",
    async (_name, runner) => {
      const automation = randomUUID();
      await q(
        `insert into automations (id, workspace_id, created_by, name, status) values ($1, $2, $3, 'Digest', 'error')`,
        [automation, WS, READER]
      );
      const run = randomUUID();
      await q(
        `insert into events (id, timestamp, type, subject_id, subject_type, user_id, data, source)
       values ($1, now(), 'agentRun.create.completed', $2, 'agentRun', $3, '{}'::jsonb, 'api')`,
        [run, run, runner]
      );
      const turn = randomUUID();
      await q(
        `insert into chat_turns (id, user_id, status) values ($1, $2, 'failed')`,
        [turn, runner]
      );
      const parked = 'Send them again, with "Try again".';
      for (const person of [READER, HOST])
        for (const [type, sourceId, body] of [
          ["automation.broken", automation, "row 42 refused"],
          ["agent.task_failed", run, "row 42 refused"],
          [
            "system.events_parked",
            null,
            `${parked} Last error: row 42 refused.`,
          ],
        ])
          await q(
            `insert into notifications (id, user_id, workspace_id, type, category, title, body, source_type, source_id, status, created_at)
           values (gen_random_uuid(), $1, $2, $3, 'system', 'T', $4, 'system', $5, 'unread', now())`,
            [person, WS, type, body, sourceId]
          );
      const bodies = async (person: string) =>
        Object.fromEntries((await listOf(person)).map((n) => [n.type, n.body]));
      expect(await bodies(READER)).toEqual({
        "automation.broken": "row 42 refused",
        "agent.task_failed": "row 42 refused",
        "system.events_parked": parked,
      });
      expect(await bodies(HOST)).toEqual({
        "automation.broken": "The automation stopped with an error.",
        "agent.task_failed": "The agent run failed.",
        "system.events_parked": parked,
      });
      // A turn of a conversation, as a run.
      await q(
        `update notifications set source_id = $1 where type = 'agent.task_failed'`,
        [turn]
      );
      expect((await bodies(READER))["agent.task_failed"]).toBe(
        "row 42 refused"
      );
      expect((await bodies(HOST))["agent.task_failed"]).toBe(
        "The agent run failed."
      );
      // Read, not rewritten.
      expect((await rowsOf("automation.broken")).map((r) => r.body)).toEqual([
        "row 42 refused",
        "row 42 refused",
      ]);
    }
  );

  it("its title on the activity feed follows its reader too", async () => {
    const goal = { ...(await goalOf(READER)), name: "Merger talks" };
    await stopOf(goal);
    const [stored] = await rowsOf("track.loop_stopped");
    expect(stored!.title).toContain("Merger talks");
    const event = randomUUID();
    await q(
      `insert into events (id, timestamp, type, subject_id, subject_type, user_id, data, source)
       values ($1, now(), 'notification.created.completed', $2, 'notification', $3, '{}'::jsonb, 'system')`,
      [event, stored!.id, READER]
    );
    const feed = subscriptionsRouter.createCaller({
      db,
      authenticated: true,
      userId: READER,
    } as never);
    const read = async () => {
      const { items } = await feed.listAll({});
      return {
        list: JSON.stringify(items.filter((e) => e.id === event)),
        fanout: JSON.stringify(
          (await feed.eventFanout({ eventId: event })).reactions
        ),
      };
    };
    const before = await read();
    expect(before.list).toContain("Merger talks");
    expect(before.fanout).toContain("Merger talks");

    await leave(READER);
    const after = await read();
    expect(after.list).toContain(NO_LONGER_OPEN);
    expect(after.list).not.toContain("Merger talks");
    expect(after.fanout).toContain(NO_LONGER_OPEN);
    expect(after.fanout).not.toContain("Merger talks");
  });
});
