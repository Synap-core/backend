/**
 * A reader of a record is shown the linked accounts of their own connections
 * and of connections that are not personal (pod-wide, or set for the record's
 * space). A direct import is shown to the person who owns the record. Real
 * routers and floor on PGlite, two people in one space.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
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

const { connectorsRouter } = await import("./connectors-trpc.js");
const { entitiesRouter } = await import("./entities.js");

const ME = randomUUID();
const MATE = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
const RECORD = randomUUID();
const SOLO = randomUUID();
const SOLO_SPACE = randomUUID();
const TOOL = randomUUID();
const CONN = {
  mine: randomUUID(),
  mates: randomUUID(),
  podWide: randomUUID(),
  chosen: randomUUID(),
  elsewhere: randomUUID(),
};

const ctxOf = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;

const providersViaGet = async (userId: string, id = RECORD) =>
  (await entitiesRouter.createCaller(ctxOf(userId)).get({ id })).externalLinks
    ?.map((l) => l.provider)
    .sort();

const providersViaSources = async (userId: string, id = RECORD) =>
  (
    await connectorsRouter
      .createCaller(ctxOf(userId))
      .entitySources({ entityId: id })
  )
    .map((l) => l.provider)
    .sort();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
  for (const u of [ME, MATE]) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      u,
      `${u}@example.test`,
    ]);
  }
  for (const w of [SPACE, OTHER_SPACE, SOLO_SPACE]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [w, `W-${w}`, ME]
    );
  }
  for (const u of [ME, MATE]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), SPACE, u]
    );
  }
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
    [randomUUID(), SOLO_SPACE, ME]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, title, type) values ($1, $2, $3, 'Shared', 'note'), ($4, $2, $5, 'Solo', 'note')`,
    [RECORD, ME, SPACE, SOLO, SOLO_SPACE]
  );
  const secret = (id: string, owner: string, podWide: boolean) =>
    q(
      `insert into secrets (id, user_id, name, type, is_pod_wide) values ($1, $2, 'k', 'api_key', $3)`,
      [id, owner, podWide]
    );
  await secret(CONN.mine, ME, false);
  await secret(CONN.mates, MATE, false);
  await secret(CONN.podWide, MATE, true);
  await secret(CONN.chosen, ME, false);
  await secret(CONN.elsewhere, ME, false);
  for (const [conn, space] of [
    [CONN.chosen, SPACE],
    [CONN.elsewhere, OTHER_SPACE],
  ] as const) {
    await q(
      `insert into connection_sync_state (tool_id, kind, connection_id, intake) values ($1, 'event', $2, $3::jsonb)`,
      [TOOL, conn, JSON.stringify({ space })]
    );
  }
  const link = (provider: string, conn: string, entity = RECORD) =>
    q(
      `insert into entity_external_links (id, entity_id, provider, external_id, nango_connection_id, status) values ($1, $2, $3, 'ext', $4, 'active')`,
      [randomUUID(), entity, provider, conn]
    );
  await link("google", CONN.mine);
  await link("notion", CONN.mates);
  await link("slack", CONN.podWide);
  await link("hubspot", CONN.chosen);
  await link("asana", CONN.elsewhere);
  await link("file", "direct-import");
  await link("orphan", randomUUID());
  await link("file", "direct-import", SOLO);
  await link("orphan", randomUUID(), SOLO);
}, 120_000);

describe.each([
  ["entities.get", providersViaGet],
  ["connectors.entitySources", providersViaSources],
])("%s: the linked accounts a reader is shown", (_door, read) => {
  it("shows the importer their own and the shared ones", async () => {
    expect(await read(ME)).toEqual(["asana", "google", "hubspot", "slack"]);
  });

  it("shows nobody a direct import or an unreadable connection on a record others read", async () => {
    for (const reader of [ME, MATE]) {
      const seen = (await read(reader)) ?? [];
      expect(seen).not.toContain("file");
      expect(seen).not.toContain("orphan");
    }
  });

  it("shows the owner a direct import and an unreadable connection on a record nobody else reads", async () => {
    expect(await read(ME, SOLO)).toEqual(["file", "orphan"]);
  });

  it("shows a colleague who reads the record only their own and the shared ones", async () => {
    expect(await read(MATE)).toEqual(["hubspot", "notion", "slack"]);
  });

  it("shows a colleague no link of another person's personal connection", async () => {
    const seen = (await read(MATE)) ?? [];
    for (const hidden of ["google", "asana"]) {
      expect(seen).not.toContain(hidden);
    }
  });
});
