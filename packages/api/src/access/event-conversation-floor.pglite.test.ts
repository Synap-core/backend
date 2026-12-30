/**
 * An event about a message is given to the readers of its channel, whatever
 * space it is stamped with (founder decision eff3f76e, 2026-12-26). Through the
 * REAL event doors and the REAL `EventRepository` SQL on PGlite.
 *
 * Rows hold:
 *  - the events of a conversation (`external_message.*`, `message.received`, a
 *    chat with an AI) are found and counted by its owner, its roster and the
 *    readers of a group room, and by nobody else;
 *  - an event that names no channel is its owner's;
 *  - a run that read a chat is its person's;
 *  - a pod admin's audit log keeps the fact that a message came and shows
 *    nothing of what was said; a run's answer is not on it.
 */

import { describe, it, expect, vi, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  h.db = db;
  // The REAL repository over PGlite: `unsafe(sql, params)` is the one
  // postgres.js method its query wrapper uses.
  const Repo = actual.EventRepository as new (sql: unknown) => unknown;
  const repo = new Repo({
    unsafe: async (sql: string, params: unknown[]) =>
      (await client.query(sql, params)).rows,
  });
  return {
    ...actual,
    db,
    getDb: async () => db,
    eventRepository: repo,
    getEventRepository: () => repo,
  };
});
vi.mock("../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: async () => false,
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { auditEventData } from "./audit-event-data.js";
import { eventsRouter } from "../routers/events.js";
import { systemRouter } from "../routers/system.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "owner-cf"; // has the conversations
const MATE = "mate-cf"; // an admin of the space
const WATCHER = "watcher-cf"; // in the space, on DM's roster
const ADMIN = "admin-cf"; // a pod admin, not in the space
const WS = randomUUID();
const POD_ADMIN_WS = randomUUID();
const DM = randomUUID(); // OWNER's LinkedIn conversation, stamped WS
const CHAT = randomUUID(); // OWNER's chat with their AI, in WS
const GROUP = randomUUID(); // a group room of WS
const TEXT = "the client's private words";
/** What a run that read a chat leaves on the log. */
const HISTORY_RUN_DATA = {
  kind: "capability_run",
  verbId: "channel.history",
  runResult: { channels: [{ messages: [{ content: TEXT }] }] },
};

const E = {
  DM_TEXT: randomUUID(),
  DM_FACT: randomUUID(),
  CHAT_FACT: randomUUID(),
  NO_CHANNEL: randomUUID(),
  GROUP_FACT: randomUUID(),
  RECORD: randomUUID(),
  HISTORY_RUN: randomUUID(),
};
const nameOf = new Map<string, string>(
  Object.entries(E).map(([k, v]) => [v, k])
);
const names = (rows: Array<{ id: string }>) =>
  rows.map((r) => nameOf.get(r.id) ?? r.id).sort();
const as = (userId: string) =>
  ({ db: h.db, authenticated: true, userId, workspaceId: null }) as never;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

  for (const u of [OWNER, MATE, WATCHER, ADMIN]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@x`]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), u]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values
       ($1, 'CRM', $3, null, '{}'::jsonb), ($2, 'Pod admin', $3, 'pod-admin', '{}'::jsonb)`,
    [WS, POD_ADMIN_WS, OWNER]
  );
  for (const [ws, user, role] of [
    [WS, OWNER, "owner"],
    [WS, MATE, "admin"],
    [WS, WATCHER, "editor"],
    [POD_ADMIN_WS, ADMIN, "admin"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), ws, user, role]
    );
  for (const [id, type, source] of [
    [DM, "external", "linkedin"],
    [CHAT, "thread", null],
    [GROUP, "group", null],
  ])
    await q(
      `insert into channels (id, user_id, workspace_id, channel_type, status, external_source, metadata)
       values ($1, $2, $3, $4, 'active', $5, '{}'::jsonb)`,
      [id, OWNER, WS, type, source]
    );
  await q(
    `insert into channel_members (id, channel_id, member_id, member_kind, role) values ($1, $2, $3, 'human', 'member')`,
    [randomUUID(), DM, WATCHER]
  );

  const ev = (
    id: string,
    type: string,
    subjectType: string,
    data: Record<string, unknown>
  ) =>
    q(
      `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id, workspace_id, source)
       values ($1, now(), $2, $3, $4, $5::jsonb, $6, $7, 'api')`,
      [id, type, randomUUID(), subjectType, JSON.stringify(data), OWNER, WS]
    );
  await ev(
    E.DM_TEXT,
    "external_message.received.completed",
    "external_message",
    {
      channelId: DM,
      provider: "linkedin",
      participantName: "Lea Lead",
      messagePreview: TEXT,
      content: TEXT,
    }
  );
  await ev(E.DM_FACT, "message.received", "channel", { channelId: DM });
  await ev(
    E.CHAT_FACT,
    "channel_message.created.completed",
    "channel_message",
    {
      channelId: CHAT,
    }
  );
  await ev(
    E.NO_CHANNEL,
    "external_message.sent.completed",
    "external_message",
    {
      content: TEXT,
    }
  );
  await ev(
    E.GROUP_FACT,
    "channel_message.created.completed",
    "channel_message",
    {
      channelId: GROUP,
    }
  );
  await ev(E.RECORD, "entity.update.completed", "entity", {});
  await ev(
    E.HISTORY_RUN,
    "ai_decision.capability_run",
    "ai_decision",
    HISTORY_RUN_DATA
  );
});

const EVERY = Object.keys(E).sort();
const READS: Array<[string, string[]]> = [
  [OWNER, EVERY],
  [MATE, ["GROUP_FACT", "RECORD"]],
  [WATCHER, ["DM_FACT", "DM_TEXT", "GROUP_FACT", "RECORD"]],
  [ADMIN, []],
];

describe("the event doors", () => {
  it.each(READS)("%s finds and counts exactly theirs", async (who, theirs) => {
    const events = eventsRouter.createCaller(as(who));
    const found = (await events.search({ limit: 100, offset: 0 })) as Array<{
      id: string;
    }>;
    expect(names(found)).toEqual(theirs);
    expect((await events.count({})).count).toBe(theirs.length);
  });

  it("naming the space, or the person who has it, does not open it", async () => {
    const events = eventsRouter.createCaller(as(MATE));
    for (const narrow of [{ workspaceId: WS }, { userId: OWNER }]) {
      const found = (await events.search({
        limit: 100,
        offset: 0,
        ...narrow,
      })) as Array<{ id: string }>;
      expect(names(found)).toEqual(["GROUP_FACT", "RECORD"]);
      expect(JSON.stringify(found)).not.toContain(TEXT);
    }
  });
});

describe("a pod admin's audit log keeps the fact and leaves out the text", () => {
  it("of a message", async () => {
    const r = await systemRouter
      .createCaller(as(ADMIN))
      .listAuditLogs({ subjectType: "external_message" });
    expect(names(r.events)).toEqual(["DM_TEXT", "NO_CHANNEL"]);
    expect(r.events.find((e) => e.id === E.DM_TEXT)!.data).toEqual({});
    expect(JSON.stringify(r)).not.toContain(TEXT);
    expect(JSON.stringify(r)).not.toContain("Lea Lead");
  });

  it("of a run that read a chat: not listed, and it would show nothing", async () => {
    const r = await systemRouter
      .createCaller(as(ADMIN))
      .listAuditLogs({ subjectType: "ai_decision" });
    expect(r.events).toEqual([]);
    expect(
      auditEventData({
        eventType: "ai_decision.capability_run",
        subjectType: "ai_decision",
        data: HISTORY_RUN_DATA,
      })
    ).toEqual({});
  });
});
