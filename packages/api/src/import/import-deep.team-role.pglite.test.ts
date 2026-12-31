/**
 * TEAM ROLES: an import's title match from the search index (the fallback of
 * `makeGraphResolver`) links a record only when the reader's role reads it.
 * The REAL resolver on PGlite, the index stubbed to answer with the deal.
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
        // With the schema: a team role is read through relational queries.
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
import { makeGraphResolver } from "./import-deep.js";
import { runWithPersonGrantOf } from "../access/person-grant.js";

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const OWNER = "ig-owner";
const FW = "ig-field-worker";
const ED = "ig-editor";
const W = randomUUID();
const DEAL_PROFILE = randomUUID();
const FIELD_ROLE = randomUUID();
const DEAL = randomUUID();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [OWNER, FW, ED])
    await q(`insert into users (id, email, user_type) values ($1,$2,'human')`, [
      id,
      `${id}@example.test`,
    ]);
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Field',$2,'{}'::jsonb)`,
    [W, OWNER]
  );
  await q(
    `insert into grant_roles (id, scope, name, description, permissions, for_people, base, acts, came_from, never_expires)
     values ($1,'pod','Field worker','',$2::text[],true,'editor','{}'::jsonb,'person',false)`,
    [FIELD_ROLE, ["entity.engagement.read", "event.read"]]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values
       ($1,$4,$5,'owner',null), ($2,$4,$6,'editor',$8), ($3,$4,$7,'editor',null)`,
    [randomUUID(), randomUUID(), randomUUID(), W, OWNER, FW, ED, FIELD_ROLE]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$4,'owner'), ($2,$5,'member'), ($3,$6,'member')`,
    [randomUUID(), randomUUID(), randomUUID(), OWNER, FW, ED]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active)
     values ($1,'deal','Deal','kind','system','workspace',true)`,
    [DEAL_PROFILE]
  );
  await q(
    `insert into entities (id, user_id, workspace_id, profile_id, type, title, created_at, updated_at)
     values ($1,$2,$3,$4,'deal','Acme Inc',now(),now())`,
    [DEAL, OWNER, W, DEAL_PROFILE]
  );
}, 120_000);

/** The index answers with the deal, as it does for any match of the person's seat. */
const search = {
  searchCollection: async () => ({
    results: [
      { document: { id: DEAL, title: "Acme Inc", entityType: "deal" } },
    ],
  }),
};

const resolveAs = (user: string) =>
  runWithPersonGrantOf(user, () =>
    // The punctuation differs from the stored title: only the index matches.
    makeGraphResolver(search, { userId: user, workspaceId: W })(
      "deal",
      "Acme Inc."
    )
  );

describe("an import's index match links only a record the reader's role reads", () => {
  it("the control (a system row) links the deal", async () => {
    expect(await resolveAs(ED)).toBe(DEAL);
  });

  it("the Field worker's import links nothing to the deal", async () => {
    expect(await resolveAs(FW)).toBeNull();
  });
});
