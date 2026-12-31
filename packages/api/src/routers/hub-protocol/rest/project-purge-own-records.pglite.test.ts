/**
 * POST /projects/:id/purge deletes only the person's own records: the real
 * route on PGlite.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  blobsDeleted: [] as string[],
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

vi.mock("@synap/storage", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    storage: {
      delete: async (key: string) => {
        h.blobsDeleted.push(key);
      },
    },
  };
});

import { OpenAPIHono } from "@hono/zod-openapi";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { registerProjectsRoutes } from "./projects.js";
import type { HubHono, HubVariables } from "./_shared.js";

const A = "person-a";
const B = "person-b";
const ADMIN = "person-admin";
const A_AGENT = randomUUID();
const WS = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

function purge(project: { id: string; name: string }, userId: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", userId);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerProjectsRoutes(app);
  return app.request(`/projects/${project.id}/purge`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ confirm: project.name }),
  });
}

async function seedProject(owner: string) {
  const id = randomUUID();
  const name = `p-${id.slice(0, 6)}`;
  await q(
    `insert into projects (id, user_id, workspace_id, name, status) values ($1, $2, $3, $4, 'active')`,
    [id, owner, WS, name]
  );
  return { id, name };
}

/** A record with no space, with its own document unless one is given. */
async function seedRecord(owner: string, documentId?: string) {
  const id = randomUUID();
  const doc = { id: documentId ?? randomUUID(), key: "" };
  doc.key = `docs/${doc.id}`;
  if (!documentId)
    await q(
      `insert into documents (id, user_id, title, type, storage_key) values ($1, $2, 'd', 'markdown', $3)`,
      [doc.id, owner, doc.key]
    );
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, document_id) values ($1, $2, null, 'note', 't', $3)`,
    [id, owner, doc.id]
  );
  return { id, doc };
}

async function relate(source: string, target: string, type: string) {
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type) values ($1, $2, $3, $4, $5)`,
    [randomUUID(), A, source, target, type]
  );
}
const file = (record: string, project: string) =>
  relate(record, project, "belongs_to_project");

const count = async (from: string, params: unknown[]) =>
  (await q<{ n: number }>(`select count(*)::int n from ${from}`, params))
    .rows[0]!.n;
const recordExists = async (id: string) =>
  (await count(`entities where id = $1`, [id])) === 1;
const documentExists = async (id: string) =>
  (await count(`documents where id = $1`, [id])) === 1;
const filedIn = async (record: string, project: string) =>
  (await count(
    `relations where source_entity_id = $1 and target_entity_id = $2 and type = 'belongs_to_project'`,
    [record, project]
  )) === 1;

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [A, B, ADMIN])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [u, `${u}@x`]
    );
  await q(
    `insert into users (id, email, user_type, created_by_user_id) values ($1, $2, 'agent', $3)`,
    [A_AGENT, `${A_AGENT}@agent`, A]
  );
  await q(
    `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'W', '{}'::jsonb)`,
    [WS, A]
  );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $4, $5, 'owner'), ($2, $4, $6, 'editor'), ($3, $4, $7, 'admin')`,
    [randomUUID(), randomUUID(), randomUUID(), WS, A, B, ADMIN]
  );
});

describe("POST /projects/:id/purge — only the person's own records are deleted", () => {
  it("the person's record filed only there goes, with its document", async () => {
    const project = await seedProject(A);
    const mine = await seedRecord(A);
    const theirs = await seedRecord(B);
    await file(mine.id, project.id);
    await file(theirs.id, project.id);

    const res = await purge(project, A);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      podWideEntitiesDeleted: 1,
      relationsDeleted: 1,
    });
    expect(await filedIn(theirs.id, project.id)).toBe(false);
    expect(await recordExists(mine.id)).toBe(false);
    expect(await documentExists(mine.doc.id)).toBe(false);
    expect(h.blobsDeleted).toContain(mine.doc.key);
  });

  it("another person's record stays whole and is no longer filed there", async () => {
    const project = await seedProject(A);
    const theirs = await seedRecord(B);
    const other = await seedRecord(B);
    await file(theirs.id, project.id);
    await relate(theirs.id, other.id, "relates_to");

    const res = await purge(project, A);

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      podWideEntitiesDeleted: 0,
      relationsDeleted: 0,
    });
    expect(await recordExists(theirs.id)).toBe(true);
    expect(await documentExists(theirs.doc.id)).toBe(true);
    expect(h.blobsDeleted).not.toContain(theirs.doc.key);
    expect(
      await count(`relations where source_entity_id = $1`, [theirs.id])
    ).toBe(1);
    expect(await filedIn(theirs.id, project.id)).toBe(false);
  });

  it("a record owned by the person's agent goes", async () => {
    const project = await seedProject(A);
    const agents = await seedRecord(A_AGENT);
    await file(agents.id, project.id);

    expect((await purge(project, A)).status).toBe(200);

    expect(await recordExists(agents.id)).toBe(false);
    expect(await documentExists(agents.doc.id)).toBe(false);
  });

  it("a record also filed in another project stays", async () => {
    const project = await seedProject(A);
    const elsewhere = await seedProject(A);
    const shared = await seedRecord(A);
    await file(shared.id, project.id);
    await file(shared.id, elsewhere.id);

    expect((await purge(project, A)).status).toBe(200);

    expect(await recordExists(shared.id)).toBe(true);
    expect(await documentExists(shared.doc.id)).toBe(true);
    expect(await filedIn(shared.id, elsewhere.id)).toBe(true);
  });

  it("a document a kept record uses stays", async () => {
    const project = await seedProject(A);
    const mine = await seedRecord(A);
    const theirs = await seedRecord(B, mine.doc.id);
    await file(mine.id, project.id);
    await file(theirs.id, project.id);

    expect((await purge(project, A)).status).toBe(200);

    expect(await recordExists(mine.id)).toBe(false);
    expect(await recordExists(theirs.id)).toBe(true);
    expect(await documentExists(mine.doc.id)).toBe(true);
    expect(h.blobsDeleted).not.toContain(mine.doc.key);
  });

  it("a space admin who is not the creator deletes no record of the creator", async () => {
    const project = await seedProject(A);
    const creators = await seedRecord(A);
    const admins = await seedRecord(ADMIN);
    await file(creators.id, project.id);
    await file(admins.id, project.id);

    expect((await purge(project, ADMIN)).status).toBe(200);

    expect(await recordExists(creators.id)).toBe(true);
    expect(await documentExists(creators.doc.id)).toBe(true);
    expect(await recordExists(admins.id)).toBe(false);
    expect(await count(`projects where id = $1`, [project.id])).toBe(0);
  });
});
