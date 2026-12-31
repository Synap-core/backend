/**
 * `entities.countByKind` — a member's records by type, on PGlite with the
 * REAL router and every @synap/database table.
 *
 * The one property: for every kind and every space lens, the count is the
 * total `entities.list` pages through for the same person. Another person's
 * private records exist beside the member's, so a count on a wider floor
 * disagrees with the list AND with the numbers written here.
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
  const db = drizzle(client, { schema });
  return { ...actual, db, getDb: async () => db };
});

import { entitiesRouter } from "./entities.js";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import type { Context } from "../context.js";

const ME = randomUUID();
const OTHER = randomUUID();
const WS = randomUUID();
const THEIR_WS = randomUUID();

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const caller = () =>
  entitiesRouter.createCaller({
    authenticated: true,
    userId: ME,
  } as unknown as Context);

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    [ME, "Me"],
    [OTHER, "Other"],
  ]) {
    await q(
      `insert into users (id, email, name, user_type, timezone) values ($1, $2, $3, 'human', 'UTC')`,
      [id, `${name}@x.test`, name]
    );
  }
  for (const [ws, owner] of [
    [WS, ME],
    [THEIR_WS, OTHER],
  ]) {
    await q(
      `insert into workspaces (id, owner_id, name, settings) values ($1, $2, 'space', '{}'::jsonb)`,
      [ws, owner]
    );
  }
  for (const [ws, user] of [
    [WS, ME],
    [WS, OTHER],
    [THEIR_WS, OTHER],
  ]) {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'owner')`,
      [randomUUID(), ws, user]
    );
  }
  for (const [slug, scope, hints] of [
    ["note", "workspace", "{}"],
    ["person", "pod", "{}"],
    ["file", "workspace", '{"hideFromCreate":true}'],
  ]) {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, scope, entity_scope, is_active, ui_hints, origin)
       values ($1, $2, $2, 'kind', 'system', $3, true, $4::jsonb, 'user')`,
      [randomUUID(), slug, scope, hints]
    );
  }
  const record = (owner: string, ws: string | null, type: string) =>
    q(
      `insert into entities (id, user_id, workspace_id, type, title, properties, system_data) values ($1, $2, $3, $4, 'r', '{}'::jsonb, '{}'::jsonb)`,
      [randomUUID(), owner, ws, type]
    );
  await record(ME, WS, "note");
  await record(OTHER, WS, "note");
  await record(ME, null, "note");
  await record(ME, null, "person");
  await record(ME, WS, "person");
  await record(ME, WS, "file");
  // Another person's private records: never mine to count.
  await record(OTHER, null, "note");
  await record(OTHER, null, "person");
  await record(OTHER, THEIR_WS, "note");
}, 120_000);

const counted = async (workspaceId?: string | null) =>
  Object.fromEntries(
    (await caller().countByKind({ workspaceId })).kinds.map((k) => [
      k.profileSlug,
      k.count,
    ])
  );

describe("entities.countByKind", () => {
  it.each([
    ["everything I read", undefined, { note: 3, person: 2 }],
    ["one space", WS, { note: 2, person: 2 }],
    ["no space", null, { note: 1, person: 1 }],
    ["a space I am not in", THEIR_WS, { person: 1 }],
  ])("%s: each count is the list's total", async (_name, lens, expected) => {
    const counts = await counted(lens);
    for (const slug of ["note", "person"]) {
      const { total } = await caller().list({
        profileSlug: slug,
        workspaceId: lens,
      });
      expect(counts[slug] ?? 0, slug).toBe(total);
    }
    expect(counts).toEqual(expected);
  });

  it("offers no kind a person does not create", async () => {
    expect(await counted()).not.toHaveProperty("file");
  });
});
