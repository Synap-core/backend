/**
 * WHO RAISED A NOTICE (live finding, wave 3): `notification.created` fact
 * fb946844, raised by an agent's proposal inside the agent's session, named
 * the PERSON TOLD as its actor and carried no session. The fact's actor is
 * the cause's (`cause.agentUserId`) and it carries the cause's session; the
 * recipient owns the row (its read floor) and is named in the data
 * (`recipientUserId`).
 *
 * On PGlite, with the REAL `oweEvent` into the REAL event outbox (0502): the
 * owed row is what the delivery appends as the fact's ONE `events` row.
 *
 * NEGATIVE CONTROL: drop `cause` from `fromProposal` (or its `agentUserId` /
 * `sessionId` from the owe) and the proposal case goes red: no agent, no
 * session on the fact.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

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
    eventRepository: { append: async () => undefined },
  };
});
vi.mock("@synap/events", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    // Delivered after commit on a pod; here the row stays owed to be read.
    dispatchOwed: async () => 0,
  };
});
vi.mock("../expo-push.js", () => ({
  sendExpoPush: async () => ({ sent: 0, revoked: 0, failed: 0 }),
}));
vi.mock("../../utils/chat-realtime-broadcast.js", () => ({
  emitChatEvent: () => undefined,
}));
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: async () => undefined,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { NotificationService } from "../NotificationService.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const M0502 = readFileSync(
  resolve(HERE, "../../../../database/migrations/0502_event_outbox.sql"),
  "utf8"
);

const USER = "11111111-1111-4111-8111-111111111111";
const AGENT = "22222222-2222-4222-8222-222222222222";
const SPACE = "33333333-3333-4333-8333-333333333333";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

/** The owed `notification.created` fact of one notification. */
async function factOf(notificationId: string) {
  const [row] = await q<{
    user_id: string;
    agent: string | null;
    session: string | null;
    recipient: string | null;
  }>(
    `select user_id, payload->>'agentUserId' as agent,
            payload->>'sessionId' as session,
            payload->'data'->>'recipientUserId' as recipient
       from event_outbox where subject_key = $1`,
    [`notification:${notificationId}`]
  );
  return row;
}

async function notificationOf(proposalId: string) {
  const [row] = await q<{ id: string }>(
    `select id from notifications where source_id = $1`,
    [proposalId]
  );
  return row!.id;
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(`DROP TABLE IF EXISTS "event_outbox"`);
  await h.client!.exec(M0502);
  await q(
    `insert into users (id, email, timezone) values ($1, 'owner@x.test', 'UTC')`,
    [USER]
  );
}, 120_000);

describe("notification.created: the cause acts, the recipient is told", () => {
  it("an agent's proposal in its session: the fact names the AGENT and the SESSION, the person told in its data", async () => {
    const proposalId = randomUUID();
    const sessionId = randomUUID();
    await NotificationService.fromProposal({
      proposalId,
      workspaceId: SPACE,
      userId: USER,
      proposalType: "entity.update",
      agentUserId: AGENT,
      sessionId,
    });
    const fact = await factOf(await notificationOf(proposalId));
    expect(fact).toEqual({
      user_id: USER,
      agent: AGENT,
      session: sessionId,
      recipient: USER,
    });
  });

  it("a pod-wide proposal's notice carries the same cause", async () => {
    const proposalId = randomUUID();
    const sessionId = randomUUID();
    await NotificationService.fromPodWideProposal({
      proposalId,
      recipientUserIds: [USER],
      proposalType: "entity.update",
      agentUserId: AGENT,
      sessionId,
    });
    const fact = await factOf(await notificationOf(proposalId));
    expect(fact).toMatchObject({ agent: AGENT, session: sessionId });
  });

  it("CONTROL: a notice with no cause names no agent and no session (as before)", async () => {
    const id = await NotificationService.create({
      type: "proposal.created",
      workspaceId: SPACE,
      userId: USER,
      sourceType: "proposal",
      sourceId: randomUUID(),
      data: { proposalType: "entity.update", description: "x" },
    });
    expect(await factOf(id!)).toEqual({
      user_id: USER,
      agent: null,
      session: null,
      recipient: USER,
    });
  });
});
