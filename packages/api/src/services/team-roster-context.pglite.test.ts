/**
 * Whose names a turn or a capture is told, on PGlite with the real space rule:
 * a space's team is told to whoever reads the space, by name.
 */
import { beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: (sql: string, params?: unknown[]) => Promise<unknown>;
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

import { db } from "@synap/database";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { loadTeamRosterForCapture } from "./team-roster-context.js";

const TEAM = randomUUID();
const OTHER = randomUUID();
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const roster = (userId: string) =>
  loadTeamRosterForCapture(db as never, { workspaceId: TEAM, userId });

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const [id, name] of [
    ["owner", "Olivia"],
    ["mate", "Milo"],
    ["nameless", null],
    ["elsewhere", "Eli"],
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, 'human')`,
      [id, `${id}@x.test`, name]
    );
  for (const [id, owner] of [
    [TEAM, "owner"],
    [OTHER, "elsewhere"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, 'S', $2, '{}'::jsonb)`,
      [id, owner]
    );
  for (const [space, user] of [
    [TEAM, "owner"],
    [TEAM, "mate"],
    [TEAM, "nameless"],
    [OTHER, "elsewhere"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), space, user]
    );
}, 60_000);

it.each(["owner", "mate"])("%s reads the space: its team", async (userId) => {
  const { names, members, instructionBlock } = await roster(userId);
  expect(members.map((m) => m.displayName).sort()).toEqual([
    "Member",
    "Milo",
    "Olivia",
  ]);
  expect(instructionBlock).toContain("- Milo");
  expect(`${instructionBlock} ${names.join(" ")}`).not.toContain("@");
});

it("somebody who does not read the space: nobody", async () => {
  expect(await roster("elsewhere")).toEqual({
    names: [],
    instructionBlock: null,
    members: [],
  });
});
