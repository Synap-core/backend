/**
 * WHAT IS RUNNING: `loadLiveRunners`, read back out of PGlite. One row per
 * conversation across its sessions; only the person's; only what is live.
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const holder = vi.hoisted(() => ({ db: undefined as unknown }));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const mocked = { ...actual, getDb: async () => holder.db };
  Object.defineProperty(mocked, "db", {
    get: () => holder.db,
    enumerable: true,
  });
  return mocked;
});

import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@synap/database/schema";
import {
  allSchemaTables,
  pgliteTableDdl,
} from "../../../__tests__/pglite-ddl.js";
import { db } from "@synap/database";
import { loadLiveRunners, loadSeenWriting } from "../session-runners.js";
import { focusSessionsRouter } from "../../../routers/focus-sessions.js";

const OWNER = randomUUID();
const OTHER = randomUUID();
const ONE = randomUUID();
const TWO = randomUUID();
const THEIRS = randomUUID();
/** The owner's, holding only a row stamped as the other person's. */
const STRAY = randomUUID();
const KEY = randomUUID();

let client: PGlite;
const q = (sql: string, params: unknown[] = []) => client.query(sql, params);

const session = (id: string, owner: string, title: string) =>
  q(
    `insert into focus_sessions (id, user_id, title, goal, status, origin, metadata, started_at, created_at, updated_at)
     values ($1, $2, $3, 'g', 'active', 'user', '{}'::jsonb, now(), now(), now())`,
    [id, owner, title]
  );

const runner = (
  sessionId: string,
  owner: string,
  conv: string,
  secondsAgo: number,
  state = "busy"
) =>
  q(
    `insert into session_runners (session_id, client_key, user_id, api_key_id, harness, conversation_id, process_key, state, first_seen_at, last_seen_at)
     values ($1, $2, $3, $4, 'claude-code', $5, '', $6, now(), now() - make_interval(secs => $7))`,
    [
      sessionId,
      `key:${KEY}|conv:claude-code:${conv}`,
      owner,
      KEY,
      conv,
      state,
      secondsAgo,
    ]
  );

beforeAll(async () => {
  client = new PGlite();
  for (const t of allSchemaTables()) await client.exec(pgliteTableDdl(t));
  holder.db = drizzle(client, { schema });
  await session(ONE, OWNER, "First");
  await session(TWO, OWNER, "Second");
  await session(THEIRS, OTHER, "Not mine");
  await session(STRAY, OWNER, "Stray");
  // One conversation on two sessions; the newer row says `idle`.
  await runner(ONE, OWNER, "a", 60);
  await runner(TWO, OWNER, "a", 10, "idle");
  await runner(ONE, OWNER, "ended", 5, "ended");
  await runner(ONE, OWNER, "silent", 3600);
  await runner(THEIRS, OTHER, "theirs", 5);
  // Never written by the stamp, which checks the owner: each of the read's two
  // owner filters holds on its own.
  await runner(THEIRS, OWNER, "on-their-session", 5);
  await runner(STRAY, OTHER, "their-row", 5);
});

describe("loadLiveRunners", () => {
  it("lists each live conversation of the person once, with its sessions", async () => {
    const runners = await loadLiveRunners(OWNER);
    expect(
      runners.map((r) => [
        r.conversationId,
        r.state,
        r.sessions.map((s) => s.title).sort(),
      ])
    ).toEqual([["a", "idle", ["First", "Second"]]]);
  });

  it("never shows another person's runners, nor a runner on their session", async () => {
    const shown = (await loadLiveRunners(OWNER)).map((r) => r.conversationId);
    expect(shown).not.toContain("theirs");
    expect(shown).not.toContain("on-their-session");
    expect(shown).not.toContain("their-row");
  });
});

describe("seen writing: derived from the write receipts, never a runner", () => {
  const COMPUTER = randomUUID();
  const HOOKLESS = randomUUID();
  const HOSTED = randomUUID();
  const HOOKED = randomUUID();

  const agent = (id: string, type: string, host: string | null) =>
    q(
      `insert into users (id, email, name, user_type, agent_type, host_user_id) values ($1, $2, $3, 'agent', $4, $5)`,
      [id, `${id}@x.test`, type, type, host]
    );
  const wrote = (agentId: string, sessionId: string, secondsAgo: number) =>
    q(
      `insert into proposals (id, target_type, target_id, proposal_type, status, data, agent_user_id, session_id, created_at, updated_at)
       values (gen_random_uuid(), 'entity', 'e', 'entity.create', 'auto_approved', '{"actsWithAccountOf":null}'::jsonb, $1, $2, now() - make_interval(secs => $3), now())`,
      [agentId, sessionId, secondsAgo]
    );

  beforeAll(async () => {
    await agent(COMPUTER, "machine", null);
    await q(`update users set name = 'devbox' where id = $1`, [COMPUTER]);
    await agent(HOOKLESS, "opencode", COMPUTER);
    await agent(HOSTED, "chatgpt", null);
    await agent(HOOKED, "claude-code", COMPUTER);
    await wrote(HOOKLESS, ONE, 100);
    await wrote(HOOKLESS, TWO, 20);
    await wrote(HOOKLESS, THEIRS, 5);
    await wrote(HOSTED, ONE, 5);
    await wrote(HOOKED, ONE, 5);
  });

  it("an agent on a computer that wrote lately, with its own sessions only", async () => {
    const seen = await loadSeenWriting(OWNER, { without: new Set([HOOKED]) });
    expect(seen).toEqual([
      {
        agentUserId: HOOKLESS,
        harness: "opencode",
        computer: "devbox",
        machineUserId: COMPUTER,
        lastSeenAt: expect.any(String),
        sessions: [
          { id: TWO, title: "Second" },
          { id: ONE, title: "First" },
        ],
      },
    ]);
  });

  it("a write older than the window is not seen", async () => {
    const later = new Date(Date.now() + 10 * 60_000);
    expect(await loadSeenWriting(OWNER, { now: later })).toEqual([]);
  });
});

describe("focusSessions.liveRunners", () => {
  const caller = (agent: boolean) =>
    focusSessionsRouter.createCaller({
      db,
      authenticated: true,
      userId: OWNER,
      ...(agent
        ? { keyType: "hub_inbound", agentUserId: randomUUID() }
        : { session: { id: "s" } }),
    } as never);

  it("answers the person signed in", async () => {
    const { runners } = await caller(false).liveRunners();
    expect(runners.map((r) => r.conversationId)).toEqual(["a"]);
  });

  it("refuses an agent's key, which reads as its person", async () => {
    await expect(caller(true).liveRunners()).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "Only the person can list what is running.",
    });
  });
});
