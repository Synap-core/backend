/**
 * A space open to the pod is read by the members of the pod, on PGlite through
 * the access rules and two real doors. A seat in one space, a project, or an
 * account that joined nothing opens no such space. The pod's common link types
 * are read by whoever holds a seat somewhere (a person with no seat is no pod
 * reader); the kinds their pages need are given to everybody who holds a seat.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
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

import {
  automations,
  channels,
  documents,
  entities,
  projects,
  relationDefs,
  users,
  views,
} from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { entitiesRouter } from "../routers/entities.js";
import { profilesRouter } from "../routers/profiles.js";
import { workspacesRouter } from "../routers/workspaces.js";
import { getUserWorkspaceIds } from "../utils/workspace-membership.js";
import { db, podReaderWhere, wholePodReaderWhere } from "@synap/database";
import { AccessContext, scopedDb } from "./index.js";

const AUTHOR = "author";
const SEAT = randomUUID();
const OPEN = randomUUID();
const CLOSED = randomUUID();
const PROJECT = randomUUID();
const POD_ADMIN = randomUUID();
const LINK_TYPE = randomUUID();
const KIND = randomUUID();
const SPACE_KIND = randomUUID();
const POD_ROOM = randomUUID();
const TABLES = {
  record: entities,
  document: documents,
  view: views,
  project: projects,
  automation: automations,
} as const;
/** One row of each kind, kept in the open space and in the closed one. */
const IN_OPEN = Object.fromEntries(
  Object.keys(TABLES).map((k) => [k, randomUUID()])
);
const IN_CLOSED = Object.fromEntries(
  Object.keys(TABLES).map((k) => [k, randomUUID()])
);

const q = (sql: string, params?: unknown[]) => h.client!.query(sql, params);
const ctx = (userId: string) =>
  ({
    authenticated: true,
    userId,
    user: { id: userId },
    session: { id: "s" },
    workspaceId: null,
  }) as never;

async function reads(userId: string) {
  const seen = async (rows: Record<string, string>) => {
    const out: string[] = [];
    for (const [kind, table] of Object.entries(TABLES)) {
      const found = await scopedDb(
        AccessContext.operator({ userId })
      ).findMany<{
        id: string;
      }>(table);
      if (found.some((r) => r.id === rows[kind])) out.push(kind);
    }
    return out;
  };
  return {
    open: await seen(IN_OPEN),
    closed: await seen(IN_CLOSED),
    listsTheSpace: (
      await workspacesRouter.createCaller(ctx(userId)).list()
    ).some((w: { id: string }) => w.id === OPEN),
    canUseTheSpace: (await getUserWorkspaceIds(userId)).includes(OPEN),
    opensTheRecord: await entitiesRouter
      .createCaller(ctx(userId))
      .get({ id: IN_OPEN.record! })
      .then(
        () => true,
        () => false
      ),
  };
}

beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  for (const id of [
    AUTHOR,
    "one-space",
    "project-only",
    "pod-member",
    "guest",
    "joined-nothing",
    "removed-with-seat",
    "pod-admin",
    "pod-owner",
    "row-owner",
  ])
    await q(
      `insert into users (id, email, name, user_type) values ($1, $2, $1, 'human')`,
      [id, `${id}@x.test`]
    );
  for (const [agent, person] of [
    ["agent-of-member", "pod-member"],
    ["agent-of-seat", "one-space"],
  ])
    await q(
      `insert into users (id, email, name, user_type, created_by_user_id) values ($1, $2, $1, 'agent', $3)`,
      [agent, `${agent}@x.test`, person]
    );
  await q(
    `insert into relation_defs (id, slug, display_name, user_id) values ($1, 'about', 'About', $2)`,
    [LINK_TYPE, AUTHOR]
  );
  await q(
    `insert into channels (id, user_id, title, channel_type, status, metadata) values ($1, $2, 'Everybody', 'group', 'active', '{}'::jsonb)`,
    [POD_ROOM, AUTHOR]
  );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope) values ($1, 'note', 'Note', 'kind', 'system')`,
    [KIND]
  );
  for (const [id, name, visibility] of [
    [SEAT, "Clients", "members"],
    [OPEN, "Open", "pod_visible"],
    [CLOSED, "Closed", "members"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, jsonb_build_object('workspaceVisibility', $4::text))`,
      [id, name, AUTHOR, visibility]
    );
  await q(
    `insert into profiles (id, slug, display_name, profile_kind, scope, workspace_id) values ($1, 'case', 'Case', 'kind', 'workspace', $2)`,
    [SPACE_KIND, SEAT]
  );
  for (const user of ["one-space", "removed-with-seat"])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), SEAT, user]
    );
  await q(
    `insert into workspaces (id, name, owner_id, system_slug, settings) values ($1, 'Pod admin', $2, 'pod-admin', '{}'::jsonb)`,
    [POD_ADMIN, AUTHOR]
  );
  for (const [user, role] of [
    ["pod-owner", "owner"],
    ["pod-admin", "admin"],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), POD_ADMIN, user, role]
    );
  await q(
    `insert into pod_members (id, user_id, pod_role) values ($1, 'row-owner', 'owner')`,
    [randomUUID()]
  );
  await q(
    `insert into pod_members (id, user_id, pod_role, removed_at) values ($1, 'pod-member', 'member', null), ($2, 'removed-with-seat', 'member', now())`,
    [randomUUID(), randomUUID()]
  );
  await q(
    `insert into projects (id, name, user_id, workspace_id) values ($1, 'Portal', $2, $3)`,
    [PROJECT, AUTHOR, SEAT]
  );
  for (const [user, role] of [
    ["project-only", "viewer"],
    ["guest", "guest"],
  ])
    await q(
      `insert into project_members (id, project_id, user_id, role) values ($1, $2, $3, $4)`,
      [randomUUID(), PROJECT, user, role]
    );
  for (const [rows, space] of [
    [IN_OPEN, OPEN],
    [IN_CLOSED, CLOSED],
  ] as const) {
    await q(
      `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values ($1, $2, 'D', 'markdown', $3, 1, 1)`,
      [rows.document, AUTHOR, space]
    );
    await q(
      `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values ($1, $2, 'R', 'note', $3, '{}'::jsonb, '{}'::jsonb)`,
      [rows.record, AUTHOR, space]
    );
    for (const table of ["views", "projects"] as const)
      await q(
        `insert into ${table} (id, user_id, name, workspace_id) values ($1, $2, 'N', $3)`,
        [table === "views" ? rows.view : rows.project, AUTHOR, space]
      );
    await q(
      `insert into automations (id, created_by, name, status, workspace_id) values ($1, $2, 'A', 'active', $3)`,
      [rows.automation, AUTHOR, space]
    );
  }
}, 60_000);

const EVERY = ["record", "document", "view", "project", "automation"];
const OPEN_SPACE = {
  open: EVERY,
  closed: [],
  listsTheSpace: true,
  canUseTheSpace: true,
  opensTheRecord: true,
};
const NOTHING = {
  open: [],
  closed: [],
  listsTheSpace: false,
  canUseTheSpace: false,
  opensTheRecord: false,
};

it.each([
  ["a member of the pod", "pod-member", OPEN_SPACE],
  ["the agent of a member of the pod", "agent-of-member", OPEN_SPACE],
  ["the owner of the pod with no member row", "pod-owner", OPEN_SPACE],
  ["the owner of the pod by the member row alone", "row-owner", OPEN_SPACE],
  ["an admin of the pod with no member row", "pod-admin", OPEN_SPACE],
  ["a person invited to one space", "one-space", NOTHING],
  ["the agent of a person invited to one space", "agent-of-seat", NOTHING],
  ["a member of one project", "project-only", NOTHING],
  ["a guest of a project", "guest", NOTHING],
  ["an account that joined nothing", "joined-nothing", NOTHING],
  ["somebody removed from the pod", "removed-with-seat", NOTHING],
])("%s", async (_who, userId, expected) => {
  expect(await reads(userId)).toEqual(expected);
});

it.each([
  ["one-space", true],
  ["project-only", true],
  ["pod-member", true],
  ["joined-nothing", false],
  ["guest", false],
])("%s reads the pod's common link types: %s", async (userId, expected) => {
  const found = await scopedDb(AccessContext.operator({ userId })).findMany<{
    id: string;
  }>(relationDefs);
  expect(found.some((r) => r.id === LINK_TYPE)).toBe(expected);
});

it.each([
  ["pod-member", true],
  ["agent-of-member", true],
  ["pod-owner", true],
  ["row-owner", true],
  ["pod-admin", true],
  ["one-space", false],
  ["agent-of-seat", false],
  ["project-only", false],
  ["guest", false],
  ["joined-nothing", false],
  ["removed-with-seat", false],
])("%s reads a group room kept in no space: %s", async (userId, expected) => {
  const found = await scopedDb(AccessContext.operator({ userId })).findMany<{
    id: string;
  }>(channels);
  expect(found.some((r) => r.id === POD_ROOM)).toBe(expected);
});

it.each([
  ["one-space", ["case", "note"]],
  ["agent-of-seat", ["case", "note"]],
  ["project-only", ["note"]],
  ["pod-member", ["note"]],
  ["joined-nothing", []],
])("%s is given the kinds their pages need: %j", async (userId, expected) => {
  const { profiles } = await profilesRouter
    .createCaller(ctx(userId))
    .list({ profileSlugs: ["note", "case"] });
  expect(profiles.map((p) => p.slug).sort()).toEqual(expected);
});

describe("the pod's own service principal is not an account with no seat", () => {
  const asKey = (userId: string, keyType: string | null) =>
    ({
      authenticated: true,
      userId,
      user: { id: userId },
      session: { id: "s" },
      workspaceId: null,
      ...(keyType ? { apiKeyId: randomUUID(), keyType } : {}),
    }) as never;
  const kinds = async (c: never) =>
    (
      await profilesRouter.createCaller(c).list({ profileSlugs: ["note"] })
    ).profiles.map((p) => p.slug);

  it("its service key (no user row) is given the pod's kinds", async () => {
    expect(await kinds(asKey("system", "system"))).toEqual(["note"]);
    expect(await kinds(asKey("system", "is_internal"))).toEqual(["note"]);
  });

  it("an account with no seat is still given none, with or without a user key", async () => {
    expect(await kinds(asKey("joined-nothing", null))).toEqual([]);
    expect(await kinds(asKey("joined-nothing", "user_pat"))).toEqual([]);
  });

  it("somebody who only sends the id 'system' is given none", async () => {
    expect(await kinds(asKey("system", null))).toEqual([]);
    expect(await kinds(asKey("system", "user_pat"))).toEqual([]);
  });
});

it("opens a space to nobody the older rule kept out", async () => {
  // The older rule let every pod reader into an open space. The people of the
  // pod are fewer, never others.
  const people = await db
    .select({ id: users.id, reader: podReaderWhere(users.id) })
    .from(users)
    .where(wholePodReaderWhere(users.id));
  expect(people.map((p) => p.id).sort()).toEqual([
    "agent-of-member",
    "pod-admin",
    "pod-member",
    "pod-owner",
    "row-owner",
  ]);
  expect(people.every((p) => p.reader === true)).toBe(true);
});
