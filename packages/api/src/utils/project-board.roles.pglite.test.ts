/**
 * A project seat writes or manages by the BASE of the team role it holds
 * (`teamRoleOf`), not by a list of seat roles in code (team roles, step 8).
 *
 * Real Postgres (PGlite) with every Drizzle table (`pgliteAllTablesDdl`). A custom role is a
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

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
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
const ADMIN_SEAT = "admin-seat-from-before";
const OWNER_SEAT = "owner-by-member-row";
const MAKER_AGENT = "agent-of-the-maker";
const OWNER_SEAT_AGENT = "agent-of-the-owner-seat";
const VIEWER_AGENT = "agent-of-custom-viewer";
const SPACE_ONLY = "space-editor-not-in-project";
const POD_ONLY = "pod-admin-not-in-project";
const ADMIN_EDITS_SPACE = "project-admin-and-space-editor";
const ADMIN_VIEWS_SPACE = "project-admin-and-space-viewer";
const IN_SPACE = randomUUID(); // a project of the space WS

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);

const board = {
  type: "whiteboard",
  workspaceId: null,
  projectId: PROJECT,
  exposedAt: new Date(),
  metadata: { scopedSurface: true },
};

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());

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
  // A project in a space: a project admin from before who also holds a seat
  // there keeps the board when that seat may change things, not when it views.
  await q(
    `insert into projects (id, user_id, workspace_id) values ($1,$2,$3)`,
    [IN_SPACE, MAKER, WS]
  );
  for (const [user, spaceRole, spaceTeamRole] of [
    [ADMIN_EDITS_SPACE, "editor", null],
    [ADMIN_VIEWS_SPACE, "viewer", VIEWER_ROLE],
  ] as const) {
    await q(
      `insert into project_members (id, project_id, user_id, role, team_role_id) values ($1,$2,$3,'admin',null)`,
      [randomUUID(), IN_SPACE, user]
    );
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role, team_role_id) values ($1,$2,$3,$4,$5)`,
      [randomUUID(), WS, user, spaceRole, spaceTeamRole]
    );
  }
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

describe("a project admin from before, with a seat in the project's space", () => {
  it.each([
    [ADMIN_EDITS_SPACE, true, true], // the space's seat may change things: the board stays theirs
    [ADMIN_VIEWS_SPACE, false, false], // the space's seat only views: it can only limit further
  ] as const)("%s: writes %s, manages %s", async (who, writes, manages) => {
    expect(await holdsProjectRole(who, IN_SPACE, "write")).toBe(writes);
    expect(await holdsProjectRole(who, IN_SPACE, "manage")).toBe(manages);
  });
});

describe("a project seat writes and manages by its role's base", () => {
  it.each([
    [MAKER, true, true], // the project's own owner, no member row
    [PLAIN_EDITOR, true, false], // no team role: as before
    [PLAIN_VIEWER, false, false],
    [ADMIN_SEAT, true, true], // given before team roles: it goes on managing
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
