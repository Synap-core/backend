/**
 * What a role lets its holder READ is one answer for the check of a role given
 * and for the read itself, on PGlite with every @synap/database table.
 *
 *  - For each pair of roles: where the check says "no wider than the giver's",
 *    every row the new role reads, the giver reads, through the REAL read
 *    clause (`personGrantReadClause` under `personGrantOf`), table by table.
 *  - A role limits reads at the place it is given: a role that names no record
 *    in one space takes nothing from the limit of another.
 *  - A guest seat answers only for somebody no other seat reaches there.
 *
 * Asked: the clause itself, below which the floors decide who reads a space.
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

import { db, GrantRoleRepository, personGrantOf } from "@synap/database";
import { roleAnswerOf, teamRoleOf } from "@synap/database";
import {
  automations,
  documents,
  entities,
  projects,
  views,
} from "@synap/database/schema";
import type { GrantRoleRecord } from "@synap/database/schema";
import { pgliteAllTablesDdl } from "../__tests__/pglite-ddl.js";
import { expectNoneFound } from "../__tests__/scan-count.js";
import { personGrantReadClause } from "../access/grant-read.js";
import { stillWithin, widthOf } from "./team-roles.js";

const AUTHOR = randomUUID();
const S = randomUUID();
const S2 = randomUUID();
const PROJECT = randomUUID();
const TABLES = { entities, documents, views, projects, automations } as const;

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

async function person(): Promise<string> {
  const id = randomUUID();
  await q(
    `insert into users (id, email, name, user_type) values ($1, $2, 'P', 'human')`,
    [id, `${id}@x.test`]
  );
  return id;
}
let n = 0;
const role = (permissions: string[]): Promise<GrantRoleRecord> =>
  new GrantRoleRepository(db).create(AUTHOR, {
    name: `Role ${++n}`,
    permissions,
    forPeople: true,
  });
const seat = (space: string, userId: string, r: GrantRoleRecord | string) =>
  q(
    `insert into workspace_members (id, workspace_id, user_id, role, team_role_id, invited_by)
     values (gen_random_uuid(), $1, $2, $3, $4, $5)`,
    [
      space,
      userId,
      typeof r === "string" ? r : r.base,
      typeof r === "string" ? null : r.id,
      AUTHOR,
    ]
  );
const projectSeat = (userId: string, memberRole: string) =>
  q(
    `insert into project_members (id, project_id, user_id, role) values (gen_random_uuid(), $1, $2, $3)`,
    [PROJECT, userId, memberRole]
  );

/** The rows a person's roles let through, by the real clause: `table:id`. */
async function reads(personId: string): Promise<Set<string>> {
  const grant = await personGrantOf(db, personId);
  const out = new Set<string>();
  for (const [name, table] of Object.entries(TABLES)) {
    const rows = await db
      .select({ id: table.id })
      .from(table)
      .where(grant ? personGrantReadClause(table, grant, personId) : undefined);
    for (const r of rows) out.add(`${name}:${r.id}`);
  }
  return out;
}

const rows: Record<string, string> = {};
beforeAll(async () => {
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values ($1, 'a@x.test', 'A', 'human')`,
    [AUTHOR]
  );
  for (const [space, key] of [
    [S, "S"],
    [S2, "S2"],
  ] as const) {
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [space, `Space ${key}`, AUTHOR]
    );
    for (const kind of ["task", "deal"]) {
      rows[`${kind}${key}`] = randomUUID();
      await q(
        `insert into entities (id, user_id, title, type, workspace_id, properties, system_data) values ($1, $2, 'R', $3, $4, '{}'::jsonb, '{}'::jsonb)`,
        [rows[`${kind}${key}`], AUTHOR, kind, space]
      );
    }
    await q(
      `insert into documents (id, user_id, title, type, workspace_id, current_version, content_revision) values (gen_random_uuid(), $1, 'D', 'markdown', $2, 1, 1)`,
      [AUTHOR, space]
    );
    await q(
      `insert into views (id, user_id, name, workspace_id) values (gen_random_uuid(), $1, 'N', $2)`,
      [AUTHOR, space]
    );
    await q(
      `insert into automations (id, created_by, name, trigger_type, workspace_id) values (gen_random_uuid(), $1, 'N', 'manual', $2)`,
      [AUTHOR, space]
    );
  }
  await q(
    `insert into projects (id, user_id, name, workspace_id) values ($1, $2, 'Site', $3)`,
    [PROJECT, AUTHOR, S]
  );
}, 120_000);

const LISTS: string[][] = [
  ["entity.task.read"],
  ["entity.read"],
  ["document.read"],
  ["entity.task.read", "document.read"],
  ["entity.read", "document.read"],
  ["entity.task.read", "view.read"],
  ["entity.task.read", "entity.task.update"],
  ["entity.task.read", "document.read", "view.read", "automation.read"],
  // Naming documents, or views, without reading them hides them.
  ["document.create"],
  ["entity.task.read", "document.create"],
  ["document.create", "view.create"],
  ["*"],
];

describe("a role no wider than the giver's reads no row the giver does not", () => {
  it("for every pair of roles, through the read clause itself", async () => {
    const made = [];
    for (const permissions of LISTS) {
      const r = await role(permissions);
      const holder = await person();
      await seat(S, holder, r);
      made.push({ permissions, r, holder, reads: await reads(holder) });
    }
    // The lists tell roles apart: not every holder reads the same.
    expect(new Set(made.map((m) => m.reads.size)).size).toBeGreaterThan(2);

    const more: string[] = [];
    let within = 0;
    let refused = 0;
    for (const giver of made)
      for (const given of made) {
        const ok = await stillWithin(
          giver.holder,
          { kind: "space", workspaceId: S },
          widthOf(given.r)
        );
        if (!ok) {
          refused++;
          continue;
        }
        within++;
        const beyond = [...given.reads].filter((row) => !giver.reads.has(row));
        if (beyond.length > 0)
          more.push(
            `${giver.permissions.join("+")} gives ${given.permissions.join("+")}: ${beyond.length} more rows`
          );
      }
    expectNoneFound(more, "pairs of roles where the one given reads more");
    // Neither answer is the only one.
    expect(within).toBeGreaterThan(LISTS.length);
    expect(refused).toBeGreaterThan(LISTS.length);
  });
});

describe("a role limits reads at its own place", () => {
  it("a role naming no record in one space leaves the other space's limit", async () => {
    const me = await person();
    await seat(S, me, await role(["entity.task.read"]));
    await seat(S2, me, await role(["document.read"]));
    const seen = await reads(me);
    expect(seen.has(`entities:${rows.taskS}`)).toBe(true);
    expect(seen.has(`entities:${rows.dealS}`)).toBe(false);
    // Where nothing names records, nothing limits them.
    expect(seen.has(`entities:${rows.dealS2}`)).toBe(true);
  });
});

describe("a guest seat answers only for somebody nothing else reaches", () => {
  const at = { workspaceId: S, projectId: PROJECT };
  const answers = async (personId: string) =>
    (await teamRoleOf(db, personId, at))?.seat ?? null;

  it("not in front of a seat in the space, nor of a pod seat", async () => {
    const editor = await person();
    await seat(S, editor, "editor");
    await projectSeat(editor, "guest");
    expect(await answers(editor)).toBe("space");
    expect((await roleAnswerOf(db, "record.delete", editor, at))?.answer).toBe(
      "asks_first"
    );
    const member = await person();
    await q(
      `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
      [member]
    );
    await projectSeat(member, "guest");
    expect(await answers(member)).toBe("pod");
  });

  it("CONTROL: a person from outside is a guest there, and a viewer's seat still answers first", async () => {
    const outside = await person();
    await projectSeat(outside, "guest");
    expect(await answers(outside)).toBe("project");
    const viewer = await person();
    await seat(S, viewer, "editor");
    await projectSeat(viewer, "viewer");
    expect(await answers(viewer)).toBe("project");
  });

  it("nor in what a member reads: their own role's limit is the only one", async () => {
    const me = await person();
    await seat(S, me, await role(["entity.task.read"]));
    await projectSeat(me, "guest");
    const grant = await personGrantOf(db, me);
    expect(grant!.grant.scopes.some((s) => s.projectIds?.length)).toBe(false);
  });
});
