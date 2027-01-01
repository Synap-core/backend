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

// The roster names only records its reader may read: here another person's
// record holding Milo's atoms (his user id and email) and one titled like
// Olivia.
it("a record the reader may not read names nothing: no id, title or alias", async () => {
  const HELD = randomUUID();
  const NAMESAKE = randomUUID();
  for (const [id, title, props] of [
    [HELD, "Milo Private", { aliases: ["Milo Hidden Alias"] }],
    [NAMESAKE, "Olivia", { aliases: ["Olivia Hidden Alias"] }],
  ] as const)
    await q(
      `insert into entities (id, user_id, workspace_id, type, title, properties)
       values ($1, 'elsewhere', null, 'person', $2, $3::jsonb)`,
      [id, title, JSON.stringify(props)]
    );
  for (const [type, value] of [
    ["external_id", "user:mate"],
    ["email", "mate@x.test"],
  ])
    await q(
      `insert into entity_identity_signals (id, entity_id, signal_type, signal_value, source)
       values ($1, $2, $3, $4, 'test')`,
      [randomUUID(), HELD, type, value]
    );

  for (const reader of ["owner", "mate"]) {
    const out = await roster(reader);
    expect(out.members.map((m) => m.personId)).toEqual([null, null, null]);
    const text = JSON.stringify(out);
    for (const hidden of [HELD, NAMESAKE, "Milo Private", "Hidden Alias"]) {
      expect(text, `${reader}: ${hidden}`).not.toContain(hidden);
    }
  }
  // The holder reads their own record: the floor, not a blanket refusal.
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, 'elsewhere', 'editor')`,
    [randomUUID(), TEAM]
  );
  const theirs = await roster("elsewhere");
  expect(theirs.members.find((m) => m.displayName === "Milo")?.personId).toBe(
    HELD
  );
});
