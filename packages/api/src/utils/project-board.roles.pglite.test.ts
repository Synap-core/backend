/**
 * A project seat writes or manages by the BASE of the team role it holds
 * (`teamRoleOf`), not by a list of seat roles in code (team roles, step 8).
 *
 * Real Postgres (PGlite) with the Drizzle tables. A custom role is a
 * `grant_roles` row (`for_people`, with a base), given on a seat the way the
 * one write door does: the seat's `role` is the base in the words of a
 * project seat, `team_role_id` points to the row.
 *
 * NEGATIVE CONTROLS (see the lane report):
 *  - make `holdsProjectRole` ignore the base (any project seat counts) and the
 *    viewer-based custom role goes red;
 *  - drop the agent cap (`agentRoleCap`) and the agents of an owner manage;
 *  - drop the `seat === "project"` check and the space-only and pod-only
 *    members go red (a seat elsewhere must not widen a project).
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
  return { ...actual, db: drizzle(client, { schema }) };
});

import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { holdsProjectRole, isProjectBoardEditor } from "./project-board.js";

const PROJECT = randomUUID();
const WS = randomUUID();
const VIEWER_ROLE = randomUUID();
const EDITOR_ROLE = randomUUID();

const MAKER = "project-maker";
const PLAIN_EDITOR = "plain-editor";
const PLAIN_VIEWER = "plain-viewer";
const CUSTOM_VIEWER = "custom-viewer-based";
const CUSTOM_EDITOR = "custom-editor-based";
const ADMIN_SEAT = "impossible-admin-seat";
const OWNER_SEAT = "owner-by-member-row";
const MAKER_AGENT = "agent-of-the-maker";
const OWNER_SEAT_AGENT = "agent-of-the-owner-seat";
const VIEWER_AGENT = "agent-of-custom-viewer";
const SPACE_ONLY = "space-editor-not-in-project";
const POD_ONLY = "pod-admin-not-in-project";

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t) ? t.replace(/\(.*\)/, "") : "text";
    return `"${c.name}" ${type}${c.primary ? " primary key" : ""}`;
  });
  return `create table "${cfg.name}" (${cols.join(", ")});`;
}
const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const board = {
  type: "whiteboard",
  workspaceId: null,
  projectId: PROJECT,
  exposedAt: new Date(),
  metadata: { scopedSurface: true },
};

beforeAll(async () => {
  const tables = (Object.values(schema) as unknown[]).filter(
    (v): v is PgTable =>
      !!v && typeof v === "object" && Symbol.for("drizzle:IsDrizzleTable") in v
  );
  for (const t of new Map(
    tables.map((t) => [getTableConfig(t).name, t])
  ).values())
    await h.client!.exec(ddlFor(t));

  await q(`insert into projects (id, user_id) values ($1, $2)`, [
    PROJECT,
    MAKER,
  ]);
  for (const [id, name, base] of [
    [VIEWER_ROLE, "Observer", "viewer"],
    [EDITOR_ROLE, "Crew", "editor"],
  ])
    await q(
      `insert into grant_roles (id, name, base, for_people, permissions, acts) values ($1,$2,$3,true,'{}','{}')`,
      [id, name, base]
    );
  const seats: [string, string, string | null][] = [
    [PLAIN_EDITOR, "editor", null],
    [PLAIN_VIEWER, "viewer", null],
    [CUSTOM_VIEWER, "viewer", VIEWER_ROLE],
    [CUSTOM_EDITOR, "editor", EDITOR_ROLE],
    [ADMIN_SEAT, "admin", null],
    [OWNER_SEAT, "owner", null],
  ];
  for (const [user, role, teamRoleId] of seats)
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), PROJECT, user, role, teamRoleId]
    );
  for (const [id, boss] of [
    [MAKER_AGENT, MAKER],
    [OWNER_SEAT_AGENT, OWNER_SEAT],
    [VIEWER_AGENT, CUSTOM_VIEWER],
  ])
    await q(
      `insert into users (id, user_type, created_by_user_id) values ($1,'agent',$2)`,
      [id, boss]
    );
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values ($1,$2,$3,'editor')`,
    [randomUUID(), WS, SPACE_ONLY]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1,$2,'admin')`,
    [randomUUID(), POD_ONLY]
  );
});

describe("a project seat writes and manages by its role's base", () => {
  it.each([
    [MAKER, true, true], // the project's own owner, no member row
    [PLAIN_EDITOR, true, false], // no team role: as before
    [PLAIN_VIEWER, false, false],
    [ADMIN_SEAT, false, false], // a project has no admin seat: no admin reading
    [OWNER_SEAT, true, true],
    // An AI acts through its person's seat, at most as an editor.
    [MAKER_AGENT, true, false],
    [OWNER_SEAT_AGENT, true, false],
    [VIEWER_AGENT, false, false],
    [CUSTOM_EDITOR, true, false], // editor-based custom role
    [CUSTOM_VIEWER, false, false], // viewer-based custom role
    [SPACE_ONLY, false, false], // a seat elsewhere never widens the project
    [POD_ONLY, false, false],
    ["nobody", false, false],
  ] as const)("%s: writes %s, manages %s", async (who, writes, manages) => {
    expect(await holdsProjectRole(who, PROJECT, "write")).toBe(writes);
    expect(await holdsProjectRole(who, PROJECT, "manage")).toBe(manages);
  });

  it("a viewer-based custom role cannot draw on the project board; an editor-based one can", async () => {
    expect(await isProjectBoardEditor(CUSTOM_VIEWER, board)).toBe(false);
    expect(await isProjectBoardEditor(CUSTOM_EDITOR, board)).toBe(true);
  });
});
