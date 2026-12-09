/**
 * `projects.adminList` — every project on the pod as a grid card reads it
 * (decision 8ec6b558), through the REAL router on PGlite (every
 * @synap/database table; only the db handle and the pod-admin check stubbed).
 *
 * Pinned, each as a VALUE that arrives:
 *   - a pod admin reads a project they do not own, with its identity, status,
 *     phase, target date, main goal (id + name) and goal counts (open = live
 *     statuses, total = all);
 *   - `usedWorkspaces` = the spaces of its `project --uses--> workspace`
 *     links, oldest first, with names; a link of another type is not one;
 *   - a project with nothing reads measured zeros and empties;
 *   - a member is refused (FORBIDDEN);
 *   - the number of queries does not grow with the number of projects (no
 *     N+1): counted on the PGlite client, 2 projects vs 5.
 */

import { describe, it, expect, beforeAll, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => ({
  client: null as null | {
    exec: (sql: string) => Promise<unknown>;
    query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  },
  db: null as unknown,
  admins: new Set<string>(),
  queries: 0,
}));

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { PGlite } = await import("@electric-sql/pglite");
  const { drizzle } = await import("drizzle-orm/pglite");
  const schema = await import("@synap/database/schema");
  const client = new PGlite();
  // Count every statement drizzle sends (the N+1 check reads it).
  const query = client.query.bind(client);
  (client as unknown as { query: typeof query }).query = ((
    ...args: Parameters<typeof query>
  ) => {
    h.queries += 1;
    return query(...args);
  }) as typeof query;
  h.client = client as unknown as typeof h.client;
  h.db = drizzle(client, { schema });
  return { ...actual, db: h.db, getDb: async () => h.db };
});
vi.mock("../utils/workspace-role.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPodAdmin: async (userId: string) => h.admins.has(userId),
}));

import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "@synap/database/schema";
import { projectsRouter } from "./projects.js";

const ADMIN = "human-admin";
const MEMBER = "human-member";
const WS_A = randomUUID();
const WS_B = randomUUID();
const P_FULL = randomUUID();
const P_EMPTY = randomUUID();
const G_MAIN = randomUUID();

const BASIC =
  /^(text|uuid|jsonb|json|boolean|integer|bigint|real|numeric|timestamp|date|varchar|double precision|smallint)/;
function ddlFor(table: PgTable): string {
  const cfg = getTableConfig(table);
  const cols = cfg.columns.map((c) => {
    const t = c.getSQLType();
    const type = BASIC.test(t)
      ? t.replace(/\(.*\)/, "")
      : t.endsWith("[]")
        ? t
        : "text";
    const key = c.primary
      ? ` primary key${type === "uuid" ? " default gen_random_uuid()" : ""}`
      : "";
    const def =
      c.name === "created_at" || c.name === "updated_at"
        ? " default now()"
        : c.default !== undefined && typeof c.default !== "object"
          ? ` default ${typeof c.default === "string" ? `'${c.default}'` : String(c.default)}`
          : "";
    return `"${c.name}" ${type}${key}${def}`;
  });
  return `create table if not exists "${cfg.name}" (${cols.join(", ")});`;
}

const q = <T>(text: string, params?: unknown[]) =>
  h.client!.query<T>(text, params).then((r) => r.rows);

const caller = (userId: string) =>
  projectsRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

async function addProject(id: string, name: string, createdAt: string) {
  await q(
    `insert into projects (id, user_id, name, status, created_at) values ($1, $2, $3, 'active', $4)`,
    [id, MEMBER, name, createdAt]
  );
}
async function addGoal(projectId: string, status: string, id = randomUUID()) {
  await q(
    `insert into project_tracks (id, project_id, user_id, name, status) values ($1, $2, $3, $4, $5)`,
    [id, projectId, MEMBER, `Goal ${status}`, status]
  );
}
async function addLink(
  projectId: string,
  workspaceId: string,
  linkType: string,
  createdAt: string
) {
  await q(
    `insert into links (id, from_type, from_id, to_type, to_id, link_type, created_at)
     values ($1, 'project', $2, 'workspace', $3, $4, $5)`,
    [randomUUID(), projectId, workspaceId, linkType, createdAt]
  );
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  h.admins.add(ADMIN);
  for (const [id, name] of [
    [WS_A, "Sales"],
    [WS_B, "Brand"],
  ])
    await q(`insert into workspaces (id, name, owner_id) values ($1, $2, $3)`, [
      id,
      name,
      MEMBER,
    ]);

  await q(
    `insert into projects (id, user_id, workspace_id, name, description, status, phase,
       color_slot, icon, target_date, main_goal_id, created_at)
     values ($1, $2, $3, 'Launch', 'Ship the EU launch.', 'active', 'build',
       4, '🚀', '2027-03-01T00:00:00Z', $4, '2026-12-01T00:00:00Z')`,
    [P_FULL, MEMBER, WS_A, G_MAIN]
  );
  // Goals: two live (active, paused), one closed → open 2 of 3.
  await addGoal(P_FULL, "active", G_MAIN);
  await addGoal(P_FULL, "paused");
  await addGoal(P_FULL, "completed");
  // Uses: Brand linked FIRST, then Sales → [Brand, Sales]; a non-`uses`
  // link to Sales is not a usage.
  await addLink(P_FULL, WS_B, "uses", "2026-12-02T00:00:00Z");
  await addLink(P_FULL, WS_A, "uses", "2026-12-03T00:00:00Z");
  await addProject(P_EMPTY, "Empty", "2026-11-01T00:00:00Z");
  await addLink(P_EMPTY, WS_A, "feeds", "2026-12-04T00:00:00Z");
});

describe("projects.adminList", () => {
  it("a pod admin reads every project with identity, main goal, goal counts and used spaces", async () => {
    const list = await caller(ADMIN).adminList();
    expect(list.map((p) => p.id)).toEqual([P_FULL, P_EMPTY]);

    const full = list[0]!;
    expect(full).toMatchObject({
      name: "Launch",
      description: "Ship the EU launch.",
      status: "active",
      phase: "build",
      colorSlot: 4,
      icon: "🚀",
      workspaceId: WS_A,
      userId: MEMBER,
      mainGoal: { id: G_MAIN, name: "Goal active" },
      openGoalCount: 2,
      goalCount: 3,
      usedWorkspaces: [
        { id: WS_B, name: "Brand" },
        { id: WS_A, name: "Sales" },
      ],
    });
    expect(new Date(full.targetDate!).toISOString()).toBe(
      "2027-03-01T00:00:00.000Z"
    );

    expect(list[1]).toMatchObject({
      name: "Empty",
      colorSlot: null,
      icon: null,
      targetDate: null,
      mainGoal: null,
      openGoalCount: 0,
      goalCount: 0,
      usedWorkspaces: [],
    });
  });

  it("a member is refused", async () => {
    await expect(caller(MEMBER).adminList()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("the number of queries does not grow with the number of projects", async () => {
    h.queries = 0;
    await caller(ADMIN).adminList();
    const before = h.queries;
    expect(before).toBeGreaterThan(0);

    for (let i = 0; i < 3; i++) {
      const id = randomUUID();
      await addProject(id, `More ${i}`, `2026-10-0${i + 1}T00:00:00Z`);
      await addGoal(id, "active");
      await addLink(id, WS_B, "uses", `2026-12-1${i}T00:00:00Z`);
    }

    h.queries = 0;
    const list = await caller(ADMIN).adminList();
    expect(list).toHaveLength(5);
    expect(h.queries).toBe(before);
  });
});

/**
 * `projects.cards` — the same cards for a pod member (decision 8ec6b558), on
 * the same pod. Runs last: it adds a project in Brand, and the admin tests
 * above count the whole pod.
 *
 * The discriminating rows: a project of a space the member is NOT in (Launch,
 * in Sales), a pod-personal project of someone else (Empty), and, on the
 * project they DO see, a used space they are not in (Sales). The admin read
 * names each one; the member's must not.
 */
describe("projects.cards", () => {
  const OUTSIDER = "human-outsider";
  const P_BRAND = randomUUID();

  it("a member reads only the projects they may see, and only the used spaces they may see", async () => {
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), WS_B, OUTSIDER]
    );
    await q(
      `insert into projects (id, user_id, workspace_id, name, status, created_at)
       values ($1, $2, $3, 'Brand refresh', 'active', '2026-12-05T00:00:00Z')`,
      [P_BRAND, MEMBER, WS_B]
    );
    await addGoal(P_BRAND, "active");
    await addGoal(P_BRAND, "completed");
    await addLink(P_BRAND, WS_A, "uses", "2026-12-06T00:00:00Z");
    await addLink(P_BRAND, WS_B, "uses", "2026-12-07T00:00:00Z");

    // The admin read names everything: the control the floor is measured on.
    const all = await caller(ADMIN).adminList();
    expect(all.map((p) => p.id)).toEqual(
      expect.arrayContaining([P_BRAND, P_FULL, P_EMPTY])
    );
    expect(all.find((p) => p.id === P_BRAND)?.usedWorkspaces).toEqual([
      { id: WS_A, name: "Sales" },
      { id: WS_B, name: "Brand" },
    ]);

    const mine = await caller(OUTSIDER).cards();
    expect(mine.map((p) => p.id)).toEqual([P_BRAND]);
    expect(mine[0]).toMatchObject({
      name: "Brand refresh",
      workspaceId: WS_B,
      openGoalCount: 1,
      goalCount: 2,
      usedWorkspaces: [{ id: WS_B, name: "Brand" }],
    });
  });

  it("the owner reads their own projects through the same floor", async () => {
    const mine = await caller(MEMBER).cards();
    expect(mine.map((p) => p.id)).toEqual(
      expect.arrayContaining([P_BRAND, P_FULL, P_EMPTY])
    );
  });

  it("the whole-pod read still refuses a member", async () => {
    await expect(caller(OUTSIDER).adminList()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
