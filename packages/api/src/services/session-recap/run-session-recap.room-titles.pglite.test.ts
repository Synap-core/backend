/**
 * The recap posted into a session's room names a produced record only when
 * every person who reads that room may open it; the others are counted. Real:
 * the recap, the channel audience and the entity read rule on PGlite. Stubbed:
 * the message write (captured), the intelligence service (none resolved, so the
 * recap is the fixed text), the close door.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  posted: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return {
    ...actual,
    db,
    getDb: async () => db,
    insertChannelMessage: async (input: { content: string }) => {
      h.posted.push(input.content);
    },
  };
});
vi.mock("@synap/intelligence-client", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolveIntelligenceService: async () => null,
}));
vi.mock("../focus-sessions/complete-session.js", () => ({
  completeFocusSession: async () => null,
}));

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { runSessionRecap } from "./run-session-recap.js";

const OWNER = "user-owner";
const SECOND = "user-second-reader";

const q = <T>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

/** A session of OWNER's with its room, which produced one private note. */
async function recap(roster: string[]) {
  const session = randomUUID();
  const channel = randomUUID();
  const note = randomUUID();
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, status, context_object_type, context_object_id)
     values ($1, $2, null, 'group', 'active', 'focus_session', $3)`,
    [channel, OWNER, session]
  );
  for (const member of roster) {
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind)
       values (gen_random_uuid(), $1, $2, 'human')`,
      [channel, member]
    );
  }
  await q(
    `insert into focus_sessions (id, user_id, workspace_id, goal, status, channel_id, created_at, updated_at)
     values ($1, $2, null, 'Meet people', 'active', $3, now(), now())`,
    [session, OWNER, channel]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties, system_data)
     values ($1, $2, null, 'note', 'Call notes', '{}'::jsonb, '{}'::jsonb)`,
    [note, OWNER]
  );
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_at)
     values (gen_random_uuid(), 'session', $1, 'entity', $2, 'produced', now())`,
    [session, note]
  );
  await runSessionRecap({ sessionId: session, userId: OWNER });
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email) values ($1, 'a@x.test'), ($2, 'b@x.test')`,
    [OWNER, SECOND]
  );
  // Both are people of the pod: a link with no space is read by one.
  const space = randomUUID();
  await q(`insert into workspaces (id, name, owner_id) values ($1,'A',$2)`, [
    space,
    OWNER,
  ]);
  for (const user of [OWNER, SECOND]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role)
       values (gen_random_uuid(), $1, $2, 'editor')`,
      [space, user]
    );
  }
});

beforeEach(() => {
  h.posted.length = 0;
});

describe("record titles in the session recap", () => {
  it("names a record when every reader of the room may open it", async () => {
    await recap([]);
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]).toContain("Call notes");
  });

  it("counts it without a title when another reader of the room may not", async () => {
    await recap([SECOND]);
    expect(h.posted).toHaveLength(1);
    expect(h.posted[0]).not.toContain("Call notes");
    expect(h.posted[0]).toContain("Captured during this event (1)");
    expect(h.posted[0]).toContain("1 more, not named here");
  });
});
