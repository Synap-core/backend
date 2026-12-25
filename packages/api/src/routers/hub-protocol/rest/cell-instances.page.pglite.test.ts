/**
 * The Hub's cell door and the page a cell shows: the REAL route and gate, on
 * PGlite. Stubbed: side effects, the audit log.
 */
import { randomUUID } from "node:crypto";
import { OpenAPIHono } from "@hono/zod-openapi";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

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
        const db = drizzle(client, { schema });
        // PGlite is ONE connection: a transaction body runs on the same handle
        // (atomicity is not under test).
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
      }
      return state.db;
    },
    // Filing a request reads and writes inside @synap/database, which imports
    // `db` from its client module: the same PGlite.
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: {
          unsafe: async (text: string, params: unknown[] = []) =>
            (await state.client!.query(text, params)).rows,
        },
        getDb: async () => db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});

vi.mock("../../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../../database/src/client-pg.js", () => h.clientPgModule());
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const eventRepository = new Proxy(
    {},
    { get: () => async () => ({ id: globalThis.crypto.randomUUID() }) }
  );
  const db = await h.init();
  return { ...actual, db, getDb: async () => db, eventRepository };
});
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: vi.fn(async () => undefined),
  dispatchOwed: async () => 0,
  getBoss: () => ({ send: async () => null }),
}));
vi.mock("../../../utils/audit-log.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodReadOnly: vi.fn(async () => false),
}));

import {
  linksUniqueEdgeDdl,
  pgliteAllTablesDdl,
} from "../../../__tests__/pglite-ddl.js";
import type { HubHono, HubVariables } from "./_shared.js";
import { registerCellInstancesRoutes } from "./cell-instances.js";

const [EDITOR, COLLEAGUE, AGENT, SPACE, SHARED, THEIRS] = Array.from(
  { length: 6 },
  () => randomUUID()
) as [string, string, string, string, string, string];

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

/** A cell asked of the Hub, by the person or by their agent. */
async function ask(sourceDocumentId: string | undefined, agent?: string) {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("userId", EDITOR);
    if (agent) c.set("agentUserId", agent);
    c.set("scopes", ["hub-protocol.read", "hub-protocol.write"]);
    await next();
  });
  registerCellInstancesRoutes(app);
  const res = await app.request("/cell-instances", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      workspaceId: SPACE,
      cellType: "html-embed",
      ...(sourceDocumentId ? { sourceDocumentId } : {}),
    }),
  });
  return res.status;
}
const cells = () => q(`select source_document_id from cell_instances`);
const requests = () => q(`select id from proposals`);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // What a link's ON CONFLICT names: a request is filed in a session.
  await h.client!.exec(linksUniqueEdgeDdl());
  for (const [id, type, by] of [
    [EDITOR, "human", null],
    [COLLEAGUE, "human", null],
    [AGENT, "agent", EDITOR],
  ])
    await q(
      `insert into users (id, email, user_type, created_by_user_id) values ($1,$2,$3,$4)`,
      [id, `${id}@example.test`, type, by]
    );
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,'Space',$2,'{}'::jsonb)`,
    [SPACE, COLLEAGUE]
  );
  for (const [id, role] of [
    [COLLEAGUE, "owner"],
    [EDITOR, "editor"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,$4)`,
      [randomUUID(), SPACE, id, role]
    );
  for (const [id, space] of [
    [SHARED, SPACE],
    [THEIRS, null],
  ])
    await q(
      `insert into documents (id, user_id, workspace_id, title, type) values ($1,$2,$3,'Page','html')`,
      [id, COLLEAGUE, space]
    );
}, 120_000);

beforeEach(async () => {
  await q(`delete from cell_instances`);
  await q(`delete from proposals`);
});

describe("a cell made through the Hub", () => {
  it("shows a page of the space, or none", async () => {
    expect(await ask(SHARED)).toBe(200);
    expect(await cells()).toEqual([{ source_document_id: SHARED }]);
    expect(await ask(undefined)).toBe(200);
    expect(await cells()).toHaveLength(2);
  });

  it("an agent's cell on a page of the space is made or asked for", async () => {
    expect([200, 202]).toContain(await ask(SHARED, AGENT));
    expect((await cells()).length + (await requests()).length).toBe(1);
  });

  it("a page that is not there for its maker: not found, nothing asked for", async () => {
    for (const page of [THEIRS, randomUUID()])
      for (const agent of [undefined, AGENT])
        expect(await ask(page, agent)).toBe(404);
    expect(await cells()).toEqual([]);
    expect(await requests()).toEqual([]);
  });
});
