/**
 * Filing records into a project asks the person's TEAM ROLE on each record,
 * through the real filing door (`fileEntitiesGoverned`), on PGlite with every
 * @synap/database table and the real 0597 migration. Filing exposes a record
 * to the project, so it is a change of that record, where it lives now.
 *
 * Rows, each ruling out a wrong outcome:
 *  - a role that changes no record, held by an editor: refused in words and
 *    nothing filed (rules out "a person is checked at the floor only, and the
 *    role is never asked");
 *  - CONTROL: the same person, where they hold a plain seat, files (rules out
 *    "every filing is refused");
 *  - the role is asked on EACH record: a batch holding one record the role
 *    may not change is refused whole.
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
        const db = drizzle(client, { schema });
        (db as unknown as { transaction: unknown }).transaction = async (
          fn: (tx: unknown) => Promise<unknown>
        ) => fn(db);
        state.db = db;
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
vi.mock("../../../utils/audit-log.js", () => ({
  auditLog: vi.fn(async () => null),
}));
vi.mock("../../../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { pgliteAllTablesDdl } from "../../../__tests__/pglite-ddl.js";
import { fileEntitiesGoverned } from "../file-entities.js";

const EDITOR = randomUUID();
const NEIGHBOUR = randomUUID();
const SPACE = randomUUID();
const OTHER_SPACE = randomUUID();
const PROJECT = randomUUID();
let NO_CHANGE = "";

const MIGRATION_0597 = readFileSync(
  resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../database/migrations/0597_team_roles.sql"
  ),
  "utf8"
);
const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);

async function record(workspaceId: string): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into entities (id, user_id, workspace_id, type, title, properties)
     values ($1, $2, $3, 'note', 'A note', '{}'::jsonb)`,
    [id, NEIGHBOUR, workspaceId]
  );
  return id;
}
const filedCount = async () =>
  (
    await q<{ n: number }>(
      `select count(*)::int as n from relations where type = 'belongs_to_project'`
    )
  ).rows[0]!.n;

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await h.client!.exec(MIGRATION_0597);
  for (const id of [EDITOR, NEIGHBOUR])
    await q(
      `insert into users (id, email, user_type) values ($1, $2, 'human')`,
      [id, `${id}@x.test`]
    );
  NO_CHANGE = (
    await q<{ id: string }>(
      `insert into grant_roles (name, permissions, for_people, base, came_from)
       values ('Reads and adds', array['entity.*.read','entity.*.create'], true, 'editor', 'person') returning id`
    )
  ).rows[0]!.id;
  for (const ws of [SPACE, OTHER_SPACE]) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'Space', $2, '{}'::jsonb)`,
      [ws, NEIGHBOUR]
    );
    await q(
      `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
      [ws, NEIGHBOUR]
    );
  }
  // The person holds the limited role in the first space, a plain seat in the other.
  await q(
    `insert into workspace_members (workspace_id, user_id, role, team_role_id) values ($1, $2, 'editor', $3)`,
    [SPACE, EDITOR, NO_CHANGE]
  );
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [OTHER_SPACE, EDITOR]
  );
  await q(
    `insert into projects (id, name, user_id, workspace_id, status) values ($1, 'P', $2, $3, 'active')`,
    [PROJECT, NEIGHBOUR, OTHER_SPACE]
  );
}, 120_000);

describe("filing a record into a project asks the person's team role", () => {
  it("a role that changes no record is refused in words, nothing filed", async () => {
    const id = await record(SPACE);
    await expect(
      fileEntitiesGoverned({
        userId: EDITOR,
        projectId: PROJECT,
        entityIds: [id],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await filedCount()).toBe(0);
  });

  it("CONTROL: the same person, where they hold a plain seat, files", async () => {
    const id = await record(OTHER_SPACE);
    const out = await fileEntitiesGoverned({
      userId: EDITOR,
      projectId: PROJECT,
      entityIds: [id],
    });
    expect(["filed", "proposed"]).toContain(out.status);
  });

  it("the role is asked on each record: one refused record refuses the batch", async () => {
    const before = await filedCount();
    const [ok, refused] = [await record(OTHER_SPACE), await record(SPACE)];
    await expect(
      fileEntitiesGoverned({
        userId: EDITOR,
        projectId: PROJECT,
        entityIds: [ok, refused],
      })
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await filedCount()).toBe(before);
  });
});
