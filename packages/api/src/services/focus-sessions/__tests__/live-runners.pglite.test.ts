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
import { loadLiveRunners } from "../session-runners.js";

const OWNER = randomUUID();
const OTHER = randomUUID();
const ONE = randomUUID();
const TWO = randomUUID();
const THEIRS = randomUUID();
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
  // One conversation on two sessions; the newer row says `idle`.
  await runner(ONE, OWNER, "a", 60);
  await runner(TWO, OWNER, "a", 10, "idle");
  await runner(ONE, OWNER, "ended", 5, "ended");
  await runner(ONE, OWNER, "silent", 3600);
  await runner(THEIRS, OTHER, "theirs", 5);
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

  it("another person's runners are theirs", async () => {
    const runners = await loadLiveRunners(OTHER);
    expect(runners.map((r) => r.conversationId)).toEqual(["theirs"]);
  });
});
