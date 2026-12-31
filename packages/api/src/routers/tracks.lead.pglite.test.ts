/**
 * `tracks.setLead` — a PERSON puts a session in charge of a goal's
 * conversation, or releases it — through the REAL procedure and the REAL
 * `setSessionHold` on PGlite (every Drizzle table, derived). It is the same
 * door the MCP tool uses, not a second path: a live lead is never replaced,
 * and the result comes back as the door says it.
 *
 * Stubbed: the governance ladder (its own suites).
 * NOT covered: a hold that lands as a proposal (an agent's), the app-sign-in
 * refusal through a real sign-in (only its key type is pinned).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const h = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://test:test@localhost:5432/test";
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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return {
    ...actual,
    db: pg,
    getDb: async () => pg,
    oweMessageEvent: async () => null,
    dispatchMessageEvent: async () => undefined,
  };
});
const role = vi.hoisted(() => ({ denial: null as string | null }));
vi.mock("../utils/team-role-write-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  teamRoleWriteDenial: async (
    _personId: string,
    write: { subjectType: string; action: string }
  ) =>
    role.denial && write.subjectType === "track" && write.action === "update"
      ? role.denial
      : null,
}));
vi.mock("../utils/permission-check.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkPermissionOrPropose: async () => ({ granted: true }),
}));

import { APP_PERSON_KEY_TYPE } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { readGoalConversation } from "../services/focus-sessions/object-hold.js";
import { tracksRouter } from "./tracks.js";

const ME = "user-me";
const AGENT = "agent-1";

/** "One room per object", as the migration declares it. */
const ONE_ROOM = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../database/migrations/0602_goal_rooms_and_holder.sql"
  ),
  "utf8"
).match(/CREATE UNIQUE INDEX[\s\S]*?;/)![0];

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params).then((r) => r.rows);

const as = (extra: Record<string, unknown> = {}) =>
  tracksRouter.createCaller({
    db: h.db,
    authenticated: true,
    userId: ME,
    session: { identity: { id: ME } },
    ...extra,
  } as never);

async function goal(): Promise<string> {
  const projectId = randomUUID();
  const id = randomUUID();
  await q(
    `insert into projects (id, user_id, name, status) values ($1, $2, 'P', 'active')`,
    [projectId, ME]
  );
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, 'G', 'active')`,
    [id, projectId, ME]
  );
  return id;
}

async function session(status = "active"): Promise<string> {
  const id = randomUUID();
  const channelId = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, scope, status, title, context_object_type, context_object_id)
     values ($1, $2, 'group', 'pod', 'active', 'own', 'focus_session', $3)`,
    [channelId, ME, id]
  );
  await q(
    `insert into focus_sessions (id, user_id, goal, status, channel_id) values ($1, $2, 'Do it', $4, $3)`,
    [id, ME, channelId, status]
  );
  return id;
}

const leadOf = async (goalId: string) =>
  (await readGoalConversation(goalId, { userId: ME, roster: true })).lead;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(ONE_ROOM);
  await q(`insert into users (id, email) values ($1, 'a@example.test')`, [ME]);
});

describe("tracks.setLead", () => {
  it("puts a session in charge, then releases it", async () => {
    const g = await goal();
    const s = await session();
    const held = await as().setLead({ id: g, sessionId: s, lead: true });
    expect(held).toMatchObject({
      status: "held",
      holds: { type: "track", id: g },
    });
    expect(await leadOf(g)).toMatchObject({ sessionId: s });
    expect(await as().setLead({ id: g, sessionId: s, lead: false })).toEqual({
      status: "released",
    });
    expect(await leadOf(g)).toBeNull();
  });

  it("a reader who may not open the lead's session is told someone leads, never who", async () => {
    const g = await goal();
    const read = () =>
      readGoalConversation(g, { userId: "user-colleague", roster: true });
    expect(await read()).toMatchObject({ lead: null, led: false });
    await as().setLead({ id: g, sessionId: await session(), lead: true });
    expect(await read()).toMatchObject({ lead: null, led: true });
  });

  it("refuses when a live lead exists, by name, and changes nothing", async () => {
    const g = await goal();
    const first = await session();
    const second = await session();
    await as().setLead({ id: g, sessionId: first, lead: true });
    const refused = await as().setLead({
      id: g,
      sessionId: second,
      lead: true,
    });
    expect(refused).toMatchObject({ status: "refused" });
    expect(JSON.stringify(refused)).toContain("Already in charge: session");
    expect(JSON.stringify(refused)).toContain(first);
    expect(await leadOf(g)).toMatchObject({ sessionId: first });
  });

  it("only an active session takes charge", async () => {
    const g = await goal();
    const closed = await session("closed");
    expect(
      await as().setLead({ id: g, sessionId: closed, lead: true })
    ).toMatchObject({ status: "refused" });
    expect(await leadOf(g)).toBeNull();
  });

  it("releasing a session that is not this goal's lead frees nothing", async () => {
    const g = await goal();
    const other = await goal();
    const lead = await session();
    const stale = await session();
    await as().setLead({ id: g, sessionId: lead, lead: true });
    await as().setLead({ id: other, sessionId: stale, lead: true });
    // A page that read `stale` as the lead of `g`, long ago.
    expect(
      await as().setLead({ id: g, sessionId: stale, lead: false })
    ).toMatchObject({ status: "refused" });
    expect(await leadOf(g)).toMatchObject({ sessionId: lead });
    expect(await leadOf(other)).toMatchObject({ sessionId: stale });
  });

  it("refuses an agent's key and an app's sign-in, and writes nothing", async () => {
    const g = await goal();
    const s = await session();
    await expect(
      as({ agentUserId: AGENT }).setLead({ id: g, sessionId: s, lead: true })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { reasonCode: "PERSON_ONLY" },
    });
    await expect(
      as({ keyType: APP_PERSON_KEY_TYPE }).setLead({
        id: g,
        sessionId: s,
        lead: true,
      })
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      cause: { reasonCode: "GRANT_DOOR_UNSUPPORTED" },
    });
    expect(await leadOf(g)).toBeNull();
  });

  it("asks the person's team role, which may name goals: refused in its words, nothing held", async () => {
    const g = await goal();
    const s = await session();
    role.denial = "Your role does not let you change goals.";
    try {
      expect(await as().setLead({ id: g, sessionId: s, lead: true })).toEqual({
        status: "refused",
        error: "Your role does not let you change goals.",
      });
      expect(await leadOf(g)).toBeNull();
    } finally {
      role.denial = null;
    }
    expect(
      await as().setLead({ id: g, sessionId: s, lead: true })
    ).toMatchObject({ status: "held" });
  });
});
