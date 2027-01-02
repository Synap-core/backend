/**
 * Whose own request it is follows its ROW: the person it was filed for. The
 * agent is only the one that acted; its creator answers for a row that names
 * nobody. One answer for one request and for a page of them.
 *
 * Real: the tables, the review ladder and both readers of its facts.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: run a transaction body on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // The gate's reads inside @synap/database import `db` from its client
    // module, not from the package entry: route that onto the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        // The event store reads through the raw client, not through Drizzle.
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // A door owes its fact for real (`event_outbox`); the after-commit
  // delivery is not run.
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("@synap/storage", () => ({ storage: {} }));
vi.mock("../../utils/chat-realtime-broadcast.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitChatEvent: () => undefined,
}));
vi.mock("../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

vi.mock("../../services/presence/mode.js", async () =>
  (
    await import("../../services/presence/__tests__/mode-double.js")
  ).presenceModeDouble()
);
vi.mock("../../lib/event-helpers.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  logRequested: vi.fn(async () => undefined),
}));
vi.mock("../../utils/domain-event-bridge.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitHubRealtimeEvent: vi.fn(),
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import {
  computeCanReviewApproval,
  resolveViewerReviewVerdicts,
} from "./review-authority.js";

const [CREATOR, MEMBER, SHARED, OWN_AGENT, SPACE] = Array.from(
  { length: 5 },
  () => randomUUID()
) as [string, string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, type, creator] of [
    [CREATOR, "human", null],
    [MEMBER, "human", null],
    [SHARED, "agent", CREATOR],
    [OWN_AGENT, "agent", MEMBER],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, $3, $4)`,
      [id, `${id}@x.test`, type, creator]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
    [SPACE, randomUUID()]
  );
  // Neither manages the space: only "own" can admit them.
  for (const user of [CREATOR, MEMBER])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), SPACE, user]
    );
}, 120_000);

const request = (over: {
  agentUserId: string | null;
  subjectUserId: string | null;
  sourceId?: string;
  workspaceId?: string | null;
}) => ({
  id: randomUUID(),
  workspaceId: over.workspaceId ?? null,
  data: { sourceId: over.sourceId ?? over.agentUserId },
  agentUserId: over.agentUserId,
  subjectUserId: over.subjectUserId,
  targetType: "note",
  targetId: randomUUID(),
  sessionId: null,
  proposalType: "tidy",
});

/** The same answer from the ladder of one, of a page, and of a refusal. */
async function decides(
  userId: string,
  row: ReturnType<typeof request>
): Promise<{ approve: boolean; listed: boolean; refuse: boolean }> {
  const one = async (purpose: "approve" | "reject") =>
    (
      await computeCanReviewApproval({
        proposal: row,
        userId,
        roster: true,
        purpose,
        // As the approve doors and the tap in an app ask it.
        actingAgentUserId: null,
      })
    ).allowed;
  const page = await resolveViewerReviewVerdicts({
    userId,
    roster: true,
    actingAgentUserId: null,
    rows: [row],
  });
  return {
    approve: await one("approve"),
    listed: page.get(row.id)!.viewerCanReview,
    refuse: await one("reject"),
  };
}
const YES = { approve: true, listed: true, refuse: true };
const NO = { approve: false, listed: false, refuse: false };

describe.each([
  ["in no space", null],
  ["in a space", SPACE],
])("whose own request it is, %s", (_where, workspaceId) => {
  it("asked through an agent that serves several people: its person's, not the agent's creator's", async () => {
    const row = request({
      agentUserId: SHARED,
      subjectUserId: MEMBER,
      workspaceId,
    });
    expect(await decides(MEMBER, row)).toEqual(YES);
    expect(await decides(CREATOR, row)).toEqual(NO);
  });

  it("asked through one's own agent: one's own, as ever", async () => {
    const row = request({
      agentUserId: OWN_AGENT,
      subjectUserId: MEMBER,
      workspaceId,
    });
    expect(await decides(MEMBER, row)).toEqual(YES);
    expect(await decides(CREATOR, row)).toEqual(NO);
  });

  it("on an older row that names nobody, the agent's creator's", async () => {
    const row = request({
      agentUserId: SHARED,
      subjectUserId: null,
      workspaceId,
    });
    expect(await decides(CREATOR, row)).toEqual(YES);
    expect(await decides(MEMBER, row)).toEqual(NO);
  });

  it("filed for the agent itself: its person's", async () => {
    const row = request({
      agentUserId: OWN_AGENT,
      subjectUserId: OWN_AGENT,
      workspaceId,
    });
    expect(await decides(MEMBER, row)).toEqual(YES);
    expect(await decides(CREATOR, row)).toEqual(NO);
  });

  it("asked by oneself: one's own, and nobody else's by being named", async () => {
    const row = request({
      agentUserId: null,
      subjectUserId: MEMBER,
      sourceId: MEMBER,
      workspaceId,
    });
    expect(await decides(MEMBER, row)).toEqual(YES);
    expect(
      await decides(CREATOR, { ...row, data: { sourceId: CREATOR } })
    ).toEqual(NO);
  });
});
