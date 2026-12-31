/**
 * A private meeting or conversation dates a record only when nobody else reads
 * that record. The API's real audience provider and read floors, the real
 * evidence reader and door, on PGlite.
 */

import { describe, it, expect, beforeAll, beforeEach, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 120_000 });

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
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const pg = await h.init();
  return { ...actual, db: pg, getDb: async () => pg };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

await import("../access/index.js");
const { noteInteractionsFrom, rebuildLastInteraction } =
  await import("@synap/database");

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ME = randomUUID();
const MATE = randomUUID();
const W = randomUUID();
const ROLE = randomUUID();
/** Pod-wide, mine, unshared: only I read it, on a pod with a teammate too. */
const MY_CLIENT = randomUUID();
/** In the space the teammate is a member of. */
const TEAM_CLIENT = randomUUID();
const MEETING = randomUUID();
const WHEN = "2026-12-01T10:00:00.000Z";
const NOW = new Date("2026-12-31T00:00:00.000Z");

const db = () => h.db as typeof import("@synap/database").db;

async function attended(client: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type, source_kind, target_kind, state, created_at)
     values ($1,$2,$3,$4,'attended_by','entity','entity','active',now())`,
    [id, ME, MEETING, client]
  );
  return id;
}

async function lastContact(entityId: string): Promise<string | null> {
  const { rows } = (await q(
    `select properties->>'lastInteractionAt' as at from entities where id = $1`,
    [entityId]
  )) as { rows: Array<{ at: string | null }> };
  return rows[0]!.at;
}

const note = async (client: string) =>
  noteInteractionsFrom(db(), { relationIds: [await attended(client)] }, NOW);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());

  for (const u of [ME, MATE]) {
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@example.test`]
    );
  }
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'W',$2,'{}'::jsonb)`,
    [W, ME]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner'),($4,$2,$5,'editor')`,
    [randomUUID(), W, ME, randomUUID(), MATE]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'guest-role','Role','role','workspace')`,
    [ROLE]
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from entities`);
  await q(`delete from relations`);
  await q(`delete from entity_facets`);
  await q(`delete from channels`);
  await q(`delete from channel_members`);
  await q(`delete from messages`);
  for (const [id, ws, props] of [
    [MY_CLIENT, null, {}],
    [TEAM_CLIENT, W, {}],
    [MEETING, null, { startDate: WHEN }],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, type, properties) values ($1,$2,$3,'r','note',$4::jsonb)`,
      [id, ME, ws, JSON.stringify(props)]
    );
  }
});

/** My conversation with `client`, and a message I send in it at `at`. */
async function conversationWith(client: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into channels (id, user_id, channel_type, context_object_type, context_object_id) values ($1,$2,'external','entity',$3)`,
    [id, ME, client]
  );
  return id;
}

async function mail(channelId: string): Promise<void> {
  const id = randomUUID();
  await q(
    `insert into messages (id, channel_id, user_id, content, direction, timestamp) values ($1,$2,$3,'hi','outbound',$4)`,
    [id, channelId, ME, WHEN]
  );
  await noteInteractionsFrom(db(), { messageIds: [id] }, NOW);
}

const shareClient = () =>
  q(`update entities set workspace_id = $2 where id = $1`, [MY_CLIENT, W]);

describe("a conversation bound while the record was private", () => {
  it("dates it while nobody else reads it", async () => {
    await mail(await conversationWith(MY_CLIENT));
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
  });

  it("dates nothing once the record is shared and a mail arrives", async () => {
    const channel = await conversationWith(MY_CLIENT);
    await shareClient();
    await mail(channel);
    expect(await lastContact(MY_CLIENT)).toBeNull();
  });

  it("dates it when the conversation is shared with them too", async () => {
    const channel = await conversationWith(MY_CLIENT);
    await shareClient();
    await q(
      `insert into channel_members (id, channel_id, member_id, member_kind) values ($1,$2,$3,'human')`,
      [randomUUID(), channel, MATE]
    );
    await mail(channel);
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
  });

  it("the rebuild empties a date the private conversation set before sharing", async () => {
    const channel = await conversationWith(MY_CLIENT);
    await mail(channel);
    await shareClient();
    await rebuildLastInteraction(db(), { apply: true, now: NOW });
    expect(await lastContact(MY_CLIENT)).toBeNull();
  });
});

describe("a private meeting and the last-contact date", () => {
  it("dates a record nobody else reads, teammate on the pod or not", async () => {
    await note(MY_CLIENT);
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
  });

  it("dates nothing on a record a teammate reads", async () => {
    await note(TEAM_CLIENT);
    expect(await lastContact(TEAM_CLIENT)).toBeNull();
  });

  it("dates it once the meeting is shared and the link is read again", async () => {
    const edge = await attended(TEAM_CLIENT);
    await noteInteractionsFrom(db(), { relationIds: [edge] }, NOW);
    await q(
      `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), MEETING, ROLE, ME, W]
    );
    expect(await lastContact(TEAM_CLIENT)).toBeNull();
    await noteInteractionsFrom(db(), { relationIds: [edge] }, NOW);
    expect(await lastContact(TEAM_CLIENT)).toBe(WHEN);
  });

  it("an old link on a record shared since moves nothing, and keeps no date", async () => {
    const edge = await attended(MY_CLIENT);
    await noteInteractionsFrom(db(), { relationIds: [edge] }, NOW);
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
    await shareClient();
    await q(
      `update entities set last_interaction_at = null, properties = '{}'::jsonb where id = $1`,
      [MY_CLIENT]
    );
    await noteInteractionsFrom(db(), { relationIds: [edge] }, NOW);
    expect(await lastContact(MY_CLIENT)).toBeNull();
    await q(
      `update entities set last_interaction_at = $1, properties = jsonb_build_object('lastInteractionAt', $3::text) where id = $2`,
      [WHEN, MY_CLIENT, WHEN]
    );
    await rebuildLastInteraction(db(), { apply: true, now: NOW });
    expect(await lastContact(MY_CLIENT)).toBeNull();
  });

  it("the rebuild takes back a date a private meeting set, and keeps a lone one", async () => {
    await attended(TEAM_CLIENT);
    await attended(MY_CLIENT);
    await q(
      `update entities set last_interaction_at = $1, properties = jsonb_build_object('lastInteractionAt', $3::text) where id = $2`,
      [WHEN, TEAM_CLIENT, WHEN]
    );
    await rebuildLastInteraction(db(), { apply: true, now: NOW });
    expect(await lastContact(TEAM_CLIENT)).toBeNull();
    expect(await lastContact(MY_CLIENT)).toBe(WHEN);
  });
});
