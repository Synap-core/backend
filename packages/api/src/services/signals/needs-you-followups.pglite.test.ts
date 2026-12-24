/**
 * The two reads behind the union's follow-ups, on PGlite (every table):
 *   - two asks with one cause are ONE card, naming the cause and counting
 *     both (`listNeedsYouOwed` → `unionNeedsYou`);
 *   - a room's last agent line is the newest AGENT message inside the window
 *     (`lastAgentLinesOfSessions`): not the person's, not an old one.
 */
import { describe, it, expect, vi, beforeAll } from "vitest";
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
  const pg = drizzle(client, { schema });
  return { ...actual, db: pg, getDb: async () => pg };
});

import { deriveSlotKeys } from "@synap-core/types/units";
import { resolveScope } from "../../utils/scope-filter.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { listNeedsYouOwed } from "./needs-you-owed.js";
import { unionNeedsYou } from "./needs-you-union.js";
import { lastAgentLinesOfSessions } from "./open-question-sessions.js";

const ME = "user-a7";
const FIRST = randomUUID();
const SECOND = randomUUID();
const ROOM = randomUUID();
const TALKED = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ask = {
  kind: "deliverable",
  label: "Connect Stripe",
  status: "pending",
  owner: "human",
  owedSince: new Date().toISOString(),
  blockedReason: "credential",
  ask: { mode: "provide", provide: { kind: "connection", service: "Stripe" } },
};

async function session(
  id: string,
  outputs: unknown[],
  channelId: string | null = null
) {
  await q(
    `insert into focus_sessions (id, user_id, goal, title, status, origin, channel_id, expected_outputs, metadata, criteria, started_at, created_at, updated_at)
     values ($1, $2, 'work', 'Work', 'active', 'human', $3, $4::jsonb, '{}'::jsonb, '[]'::jsonb, now(), now(), now())`,
    [id, ME, channelId, JSON.stringify(outputs)]
  );
}

async function message(authorType: string, content: string, agoDays: number) {
  await q(
    `insert into messages (id, channel_id, user_id, author_type, content, timestamp)
     values ($1, $2, $3, $4, $5, now() - make_interval(days => $6))`,
    [randomUUID(), ROOM, ME, authorType, content, agoDays]
  );
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await session(FIRST, [ask]);
  await session(SECOND, [
    {
      ...ask,
      retiredAt: new Date().toISOString(),
      retiredReason: "merged",
      mergedInto: {
        sessionId: FIRST,
        key: deriveSlotKeys([ask as never])[0],
      },
    },
  ]);
  await session(TALKED, [], ROOM);
  await message("ai_agent", "Older line", 2);
  await message("ai_agent", "Pushed the\n  branch.", 1);
  await message("human", "Thanks", 0);
}, 120_000);

describe("one cause, one card", () => {
  it("two asks with the same cause: one card, its cause, both counted", async () => {
    const owedSlots = await listNeedsYouOwed({
      userId: ME,
      scope: resolveScope({}, { workspaceId: [] }),
      limit: 10,
    });
    const cards = unionNeedsYou({
      clusters: [],
      notifications: [],
      owedSlots,
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({
      causeKey: "cause:connection:stripe",
      count: 2,
    });
  });
});

describe("the last agent line of a room", () => {
  it("the newest agent message, on one line", async () => {
    const lines = await lastAgentLinesOfSessions([TALKED, FIRST]);
    expect([...lines]).toEqual([
      [TALKED, { text: "Pushed the branch.", agentUserId: null }],
    ]);
  });

  it("nothing older than the window", async () => {
    const later = new Date(Date.now() + 30 * 24 * 3_600_000);
    const lines = await lastAgentLinesOfSessions([TALKED], undefined, later);
    expect(lines.size).toBe(0);
  });
});
