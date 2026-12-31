/**
 * A record that is one person's own (no space), linked to a shared one, is not
 * there for a teammate: not as an edge, a count, a neighbour, a config link or
 * an activity line. Real routers, access registry and floors on PGlite.
 *
 * Fixture: C is a client in space W. MINE is ME's pod-wide record, unshared.
 * HAT is ME's pod-wide record wearing a role in W (shared, the control). THERE
 * is a record in a space only ME is in. All point at C with an edge stamped W.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";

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

import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";

const { relationsRouter } = await import("../routers/relations.js");
const { graphRouter } = await import("../routers/graph.js");
const { getLinksFor } = await import("../services/links/links-service.js");
const { eventVisibleWhere } = await import("./event-visibility.js");
const { playbooksRouter } = await import("../routers/playbooks.js");
const { registerLinksRoutes } =
  await import("../routers/hub-protocol/rest/links.js");

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const ME = randomUUID();
const MATE = randomUUID();
const W = randomUUID();
const ROLE = randomUUID();
const C = randomUUID();
const MINE = randomUUID();
const HAT = randomUUID();
/** A space only I am in, and a record in it. */
const CLOSED = randomUUID();
const THERE = randomUUID();

const ctx = (userId: string) =>
  ({ authenticated: true, userId, workspaceId: null }) as never;
const relationsAs = (userId: string) =>
  relationsRouter.createCaller(ctx(userId));
const sources = (rows: Array<{ sourceEntityId: string | null }>) =>
  rows.map((r) => r.sourceEntityId).sort();
const both = [MINE, HAT, THERE].sort();

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());

  for (const u of [ME, MATE]) {
    await q(`insert into users (id, email) values ($1, $2)`, [
      u,
      `${u}@example.test`,
    ]);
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
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Closed',$2,'{}'::jsonb)`,
    [CLOSED, ME]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'owner')`,
    [randomUUID(), CLOSED, ME]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, entity_scope) values ($1,'guest-role','Role','role','workspace')`,
    [ROLE]
  );
  for (const [id, ws, title] of [
    [C, W, "Client"],
    [MINE, null, "My meeting"],
    [HAT, null, "Shared meeting"],
    [THERE, CLOSED, "Closed-space meeting"],
  ] as const) {
    await q(
      `insert into entities (id, user_id, workspace_id, title, type, properties) values ($1,$2,$3,$4,'note','{}'::jsonb)`,
      [id, ME, ws, title]
    );
  }
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values ($1,$2,$3,$4,$5)`,
    [randomUUID(), HAT, ROLE, ME, W]
  );
  for (const from of [MINE, HAT, THERE]) {
    const edge = randomUUID();
    await q(
      `insert into relations (id, user_id, workspace_id, source_entity_id, target_entity_id, type, source_kind, target_kind, state, created_at)
       values ($1,$2,$3,$4,$5,'relates_to','entity','entity','active',now())`,
      [edge, ME, W, from, C]
    );
    await q(
      `insert into links (id, created_by, workspace_id, from_type, from_id, to_type, to_id, link_type, state, created_at)
       values ($1,$2,$3,'entity',$4,'entity',$5,'about','active',now())`,
      [randomUUID(), ME, W, from, C]
    );
    // Both payload spellings: the edge row's and the lifecycle fact's.
    for (const data of [
      { workspaceId: W, sourceEntityId: from, targetEntityId: C },
      { workspaceId: W, fromEntityId: from, toEntityId: C },
    ]) {
      await q(
        `insert into "${getTableConfig(schema.events).name}" (id, user_id, type, subject_type, subject_id, data, timestamp)
         values ($1,$2,'relation.create.completed','relation',$3,$4::jsonb,now())`,
        [randomUUID(), ME, edge, JSON.stringify(data)]
      );
    }
  }
}, 120_000);

describe("a teammate reading the shared record", () => {
  it("gets no edge from my own or a closed-space record, and I get all", async () => {
    const mate = await relationsAs(MATE).get({ entityId: C });
    expect(sources(mate.relations)).toEqual([HAT]);
    const me = await relationsAs(ME).get({ entityId: C });
    expect(sources(me.relations)).toEqual(both);
  });

  it("counts only what they see", async () => {
    expect((await relationsAs(MATE).getStats({ entityId: C })).total).toBe(1);
    expect((await relationsAs(ME).getStats({ entityId: C })).total).toBe(3);
  });

  it("lists no such edge in the whole list", async () => {
    const mate = await relationsAs(MATE).list({ limit: 50 });
    expect(sources(mate.relations)).toEqual([HAT]);
  });

  it("draws no such edge in a subgraph", async () => {
    const mate = await graphRouter.createCaller(ctx(MATE)).getSubgraph({
      entityIds: [C],
      includeExternalRelations: true,
    });
    expect(sources(mate.relations)).toEqual([HAT]);
  });

  it("gets no config link from my own record", async () => {
    const from = async (userId: string) =>
      (await getLinksFor(userId, "entity", C)).map((l) => l.fromId).sort();
    expect(await from(MATE)).toEqual([HAT]);
    expect(await from(ME)).toEqual(both);
  });

  it("reads no activity line naming my own record", async () => {
    const named = async (userId: string) => {
      const rows = await (h.db as typeof import("@synap/database").db)
        .select({ data: schema.events.data })
        .from(schema.events)
        .where(eventVisibleWhere({ userId, roster: false }));
      return rows
        .map((r) => {
          const d = r.data as Record<string, string>;
          return d.sourceEntityId ?? d.fromEntityId;
        })
        .sort();
    };
    expect(await named(MATE)).toEqual([HAT, HAT]);
    expect(await named(ME)).toEqual([...both, ...both].sort());
  });
});

describe("asking for the links of a record", () => {
  /** `GET /links`, as `userId`'s key. */
  const rest = async (userId: string, id: string) => {
    const app = new OpenAPIHono<{
      Variables: { userId: string; scopes: string[] };
    }>();
    app.use("*", async (c, next) => {
      c.set("userId", userId);
      c.set("scopes", ["hub-protocol.read"]);
      await next();
    });
    registerLinksRoutes(app as never);
    const res = await app.request(`/links?type=entity&id=${id}`);
    expect(res.status).toBe(200);
    return ((await res.json()) as { links: unknown[] }).links;
  };
  const trpc = (userId: string, id: string) =>
    playbooksRouter.createCaller(ctx(userId)).links.getFor({
      type: "entity",
      id,
    });

  it.each([
    ["GET /links", rest],
    ["playbooks.links.getFor", trpc],
  ] as const)(
    "%s answers an unreadable record as it answers an unknown id",
    async (_door, links) => {
      expect(await links(MATE, randomUUID())).toEqual([]);
      expect(await links(MATE, MINE)).toEqual([]);
      expect(await links(ME, MINE)).toHaveLength(1);
    }
  );
});
