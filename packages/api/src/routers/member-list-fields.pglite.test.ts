/**
 * What a list of people hands out about each of them, through the REAL
 * `workspaces.listMembers`, `workspaces.listPodMembers` and
 * `chat.listRoomMembers` on PGlite, read as a plain EDITOR of the space: the
 * EXACT set of keys, so a new column of `users` or `workspace_members` never
 * reaches the other members by existing. A key added here on purpose is one
 * the page really shows.
 *
 * Stubbed: the tRPC auth middleware (ctx is handed in).
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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

vi.mock("../trpc.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../trpc.js")>();
  return { ...actual, protectedProcedure: actual.t.procedure };
});

import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { router } from "../trpc.js";
import { membershipProcedures } from "./channels/membership.js";
import { inviteProcedures } from "./workspaces/invites.js";

const OWNER = randomUUID();
const EDITOR = randomUUID();
const APP_AGENT = randomUUID();
const WS = randomUUID();
const ROOM = randomUUID();

const asEditor = () =>
  router({
    listMembers: inviteProcedures.listMembers,
    listPodMembers: inviteProcedures.listPodMembers,
    listRoomMembers: membershipProcedures.listRoomMembers,
  }).createCaller({ userId: EDITOR, authenticated: true } as never);

const keys = (o: object) => Object.keys(o).sort();

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  const q = (sql: string, params: unknown[]) => h.client!.query(sql, params);
  for (const [id, email, name, type] of [
    [OWNER, "olive@x.test", "Olive", "human"],
    [EDITOR, "ed@x.test", "Ed", "human"],
    [APP_AGENT, "app@x.test", "An app", "agent"],
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $3, $4)`,
      [id, email, name, type]
    );
  await q(`insert into workspaces (id, name, owner_id) values ($1, 'S', $2)`, [
    WS,
    OWNER,
  ]);
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'owner'), ($1, $3, 'editor')`,
    [WS, OWNER, EDITOR]
  );
  // An app's own agent, with a seat: shown as its app, never as a member.
  await q(
    `insert into workspace_members (workspace_id, user_id, role) values ($1, $2, 'editor')`,
    [WS, APP_AGENT]
  );
  await q(
    `insert into apps (public_id, owner_user_id, name, agent_user_id) values ('app_1', $1, 'An app', $2)`,
    [OWNER, APP_AGENT]
  );
  await q(
    `insert into channels (id, user_id, workspace_id, channel_type, scope, status, title) values ($1, $2, $3, 'group', 'workspace', 'active', 'Room')`,
    [ROOM, OWNER, WS]
  );
  await q(
    `insert into channel_members (channel_id, member_id, member_kind, role) values ($1, $2, 'human', 'owner'), ($1, $3, 'human', 'member')`,
    [ROOM, OWNER, EDITOR]
  );
});

describe("a list of people hands out only what its page shows", () => {
  it("the members of a space", async () => {
    const rows = await asEditor().listMembers({ workspaceId: WS });
    // The list reads at all, and leaves out the app's own agent.
    expect(rows.map((r) => r.userId).sort()).toEqual([OWNER, EDITOR].sort());
    const olive = rows.find((r) => r.userId === OWNER)!;
    expect(keys(olive)).toEqual([
      "id",
      "invitedBy",
      "joinedAt",
      "role",
      // The team role the seat holds (0597): the page shows it.
      "teamRoleId",
      "user",
      "userId",
      "workspaceId",
    ]);
    expect(olive.user).toEqual({
      id: OWNER,
      name: "Olive",
      email: "olive@x.test",
      avatarUrl: null,
      userType: "human",
      agentType: null,
    });
  });

  it("the members across my spaces", async () => {
    const rows = await asEditor().listPodMembers();
    expect(rows).toHaveLength(2);
    const olive = rows.find((r) => r.id === OWNER)!;
    expect(keys(olive)).toEqual([
      "avatarUrl",
      "email",
      "id",
      "name",
      "primaryRole",
      "workspaceCount",
      "workspaces",
    ]);
    expect(keys(olive.workspaces[0]!)).toEqual([
      "id",
      "joinedAt",
      "name",
      "role",
    ]);
  });

  it("the people of a room", async () => {
    const { members } = await asEditor().listRoomMembers({ channelId: ROOM });
    expect(members).toHaveLength(2);
    expect(keys(members.find((m) => m.memberId === OWNER)!)).toEqual([
      "addedBy",
      "agent",
      "avatarUrl",
      "capabilities",
      "createdAt",
      "email",
      "memberId",
      "memberKind",
      "name",
      "role",
      "viewerCanRemove",
    ]);
  });
});
