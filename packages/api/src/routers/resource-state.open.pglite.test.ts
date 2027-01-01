/**
 * `resourceState.open` on PGlite, through the real router, access floor and
 * repository: which objects can be remembered, by whom, and how often.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const schema = await import("@synap/database/schema");
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const client = new PGlite();
  h.client = client as unknown as typeof h.client;
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});
vi.mock("../utils/split-brain-service.js", () => ({
  isPodReadOnly: vi.fn().mockResolvedValue(false),
}));

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { resourceStateRouter } from "./resource-state.js";

const ME = randomUUID();
const OTHER = randomUUID();
const PROJECT = randomUUID();
const DOC = randomUUID();

const q = <T = Record<string, unknown>>(sql: string, params?: unknown[]) =>
  h.client!.query<T>(sql, params);
const open = (
  userId: string,
  resourceType: "project" | "document",
  resourceId: string
) =>
  resourceStateRouter
    .createCaller({ authenticated: true, userId, workspaceId: null } as never)
    .open({ resourceType, resourceId });
const count = async (userId: string, id: string) =>
  (
    await q<{ view_count: number }>(
      `select view_count from user_entity_state where user_id=$1 and item_id=$2`,
      [userId, id]
    )
  ).rows[0]?.view_count;
const ago = (id: string, minutes: number) =>
  q(
    `update user_entity_state set last_viewed_at = now() - ($2 || ' minutes')::interval where item_id=$1`,
    [id, String(minutes)]
  );

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const u of [ME, OTHER]) {
    await q(
      `insert into users (id, email, name, user_type) values ($1,$2,'n','human')`,
      [u, `${u}@x.test`]
    );
  }
  await q(`insert into projects (id, user_id, name) values ($1,$2,'P')`, [
    PROJECT,
    ME,
  ]);
  await q(
    `insert into documents (id, user_id, title, type) values ($1,$2,'D','markdown')`,
    [DOC, ME]
  );
});

describe("resourceState.open", () => {
  it("remembers kinds beyond entity and view, once per visit", async () => {
    await open(ME, "project", PROJECT);
    await open(ME, "project", PROJECT);
    expect(await count(ME, PROJECT)).toBe(1);
    await ago(PROJECT, 29);
    await open(ME, "project", PROJECT);
    expect(await count(ME, PROJECT)).toBe(1);
    await ago(PROJECT, 31);
    await open(ME, "project", PROJECT);
    expect(await count(ME, PROJECT)).toBe(2);
  });

  it("counts the first open of something only pinned before", async () => {
    await q(
      `insert into user_entity_state (user_id, item_id, item_type, pinned) values ($1,$2,'document',true)`,
      [ME, DOC]
    );
    await open(ME, "document", DOC);
    expect(await count(ME, DOC)).toBe(1);
  });

  it("refuses what this person cannot see, and writes nothing", async () => {
    for (const [type, id] of [
      ["project", PROJECT],
      ["document", DOC],
    ] as const) {
      await expect(open(OTHER, type, id)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await count(OTHER, id)).toBeUndefined();
    }
  });
});
