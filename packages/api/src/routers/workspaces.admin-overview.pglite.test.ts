/**
 * `workspaces.adminOverview` — every space on the pod as a grid card reads it
 * (decision 8ec6b558), through the REAL router on PGlite (every
 * @synap/database table; only the db handle and the pod-admin check stubbed).
 *
 * Pinned, each as a VALUE that arrives:
 *   - a pod admin reads spaces they are not a member of, with the intent
 *     label, the identity (a malformed stored value reads as `{}`), member
 *     count, entity count, distinct kind count and last activity;
 *   - the entity counts follow THE listing rule: a soft-deleted row and a
 *     demo row (filed into a sample project) are not counted, and their later
 *     `updated_at` is not activity;
 *   - linked projects = the projects whose `uses` link points at the space
 *     (id, name, colour slot); a link of another type is not one;
 *   - source edges from `settings.defaultSources`: `readsFrom` on the
 *     consumer, `feeds` on the provider; `sourceRoles` keeps declared roles;
 *   - a member is refused (FORBIDDEN);
 *   - the number of queries does not grow with the number of spaces.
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
import { workspacesRouter } from "./workspaces.js";

const ADMIN = "human-admin";
const MEMBER = "human-member";
const OTHER = "human-other";
const WS_SALES = randomUUID();
const WS_BRAND = randomUUID();
const WS_BARE = randomUUID();
const P_LAUNCH = randomUUID();
const P_DEMO = randomUUID();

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
  workspacesRouter.createCaller({
    authenticated: true,
    userId,
    session: { id: "s" },
  } as never);

async function addSpace(
  id: string,
  name: string,
  createdAt: string,
  settings: unknown,
  description: string | null = null
) {
  await q(
    `insert into workspaces (id, name, owner_id, description, settings, created_at)
     values ($1, $2, $3, $4, $5::jsonb, $6)`,
    [
      id,
      name,
      MEMBER,
      description,
      settings === null ? null : JSON.stringify(settings),
      createdAt,
    ]
  );
}
async function addEntity(
  workspaceId: string,
  type: string,
  updatedAt: string,
  deletedAt: string | null = null,
  id = randomUUID()
) {
  await q(
    `insert into entities (id, workspace_id, user_id, type, title, updated_at, deleted_at)
     values ($1, $2, $3, $4, 'x', $5, $6)`,
    [id, workspaceId, MEMBER, type, updatedAt, deletedAt]
  );
  return id;
}

beforeAll(async () => {
  for (const value of Object.values(schema)) {
    if (is(value, PgTable)) await h.client!.exec(ddlFor(value));
  }
  h.admins.add(ADMIN);

  await addSpace(
    WS_SALES,
    "Sales",
    "2026-12-03T00:00:00Z",
    {
      intent: {
        label: "Sales · Deals",
        produces: ["deal"],
        source: "template",
      },
      identity: { colorSlot: 5, icon: "glyph:briefcase" },
      sourceRoles: { brand: "consumer", junk: "not-a-role" },
      defaultSources: { brand: { workspaceId: WS_BRAND, label: "Brand" } },
    },
    "Where deals move."
  );
  await addSpace(WS_BRAND, "Brand", "2026-12-02T00:00:00Z", {
    // A hand-edited, malformed identity reads as none chosen.
    identity: { colorSlot: 99, icon: "not an icon" },
    sourceRoles: { brand: "provider" },
  });
  await addSpace(WS_BARE, "Bare", "2026-12-01T00:00:00Z", null);

  // Members: Sales 2, Brand 1, Bare 0. The admin is a member of none.
  for (const [ws, user] of [
    [WS_SALES, MEMBER],
    [WS_SALES, OTHER],
    [WS_BRAND, MEMBER],
  ])
    await q(
      `insert into workspace_members (id, workspace_id, user_id, role) values ($1, $2, $3, 'editor')`,
      [randomUUID(), ws, user]
    );

  // Sales: 3 listable rows of 2 kinds, latest 2026-12-05.
  await addEntity(WS_SALES, "deal", "2026-12-04T00:00:00Z");
  await addEntity(WS_SALES, "deal", "2026-12-05T00:00:00Z");
  await addEntity(WS_SALES, "person", "2026-12-03T00:00:00Z");
  // Not counted, and their later updates are not activity: a deleted row and
  // a demo row (filed into a sample project).
  await addEntity(
    WS_SALES,
    "note",
    "2026-12-06T00:00:00Z",
    "2026-12-06T00:00:00Z"
  );
  const demo = await addEntity(WS_SALES, "memo", "2026-12-07T00:00:00Z");
  await q(
    `insert into projects (id, user_id, name, status, sample) values ($1, $2, 'Demo', 'active', true)`,
    [P_DEMO, MEMBER]
  );
  await q(
    `insert into relations (id, user_id, source_entity_id, target_entity_id, type)
     values ($1, $2, $3, $4, 'belongs_to_project')`,
    [randomUUID(), MEMBER, demo, P_DEMO]
  );

  // Projects using Sales: Launch (uses); Demo only `feeds` it (not a usage).
  await q(
    `insert into projects (id, user_id, name, status, color_slot) values ($1, $2, 'Launch', 'active', 7)`,
    [P_LAUNCH, MEMBER]
  );
  for (const [from, to, type] of [
    [P_LAUNCH, WS_SALES, "uses"],
    [P_DEMO, WS_SALES, "feeds"],
  ])
    await q(
      `insert into links (id, from_type, from_id, to_type, to_id, link_type)
       values ($1, 'project', $2, 'workspace', $3, $4)`,
      [randomUUID(), from, to, type]
    );
});

describe("workspaces.adminOverview", () => {
  it("a pod admin reads every space with identity, counts, linked projects and source edges", async () => {
    const list = await caller(ADMIN).adminOverview();
    expect(list.map((s) => s.id)).toEqual([WS_SALES, WS_BRAND, WS_BARE]);
    const [sales, brand, bare] = list;

    expect(sales).toMatchObject({
      name: "Sales",
      description: "Where deals move.",
      intentLabel: "Sales · Deals",
      identity: { colorSlot: 5, icon: "glyph:briefcase" },
      memberCount: 2,
      entityCount: 3,
      kindCount: 2,
      lastActivityAt: "2026-12-05T00:00:00.000Z",
      linkedProjects: [{ id: P_LAUNCH, name: "Launch", colorSlot: 7 }],
      sourceRoles: { brand: "consumer" },
      readsFrom: [WS_BRAND],
      feeds: [],
    });

    expect(brand).toMatchObject({
      identity: {},
      intentLabel: null,
      memberCount: 1,
      entityCount: 0,
      kindCount: 0,
      lastActivityAt: null,
      linkedProjects: [],
      sourceRoles: { brand: "provider" },
      readsFrom: [],
      feeds: [WS_SALES],
    });

    expect(bare).toMatchObject({
      identity: {},
      memberCount: 0,
      entityCount: 0,
      linkedProjects: [],
      sourceRoles: {},
      readsFrom: [],
      feeds: [],
    });
  });

  it("a member is refused", async () => {
    await expect(caller(MEMBER).adminOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("the number of queries does not grow with the number of spaces", async () => {
    h.queries = 0;
    await caller(ADMIN).adminOverview();
    const before = h.queries;
    expect(before).toBeGreaterThan(0);

    for (let i = 0; i < 3; i++) {
      const id = randomUUID();
      await addSpace(id, `More ${i}`, `2026-11-0${i + 1}T00:00:00Z`, {
        identity: { colorSlot: i + 1 },
        defaultSources: { brand: { workspaceId: WS_BRAND } },
      });
      await addEntity(id, "deal", "2026-12-01T00:00:00Z");
    }

    h.queries = 0;
    const list = await caller(ADMIN).adminOverview();
    expect(list).toHaveLength(6);
    expect(h.queries).toBe(before);
    expect(list.find((s) => s.id === WS_BRAND)?.feeds).toHaveLength(4);
  });
});

/**
 * `workspaces.overview` — the same cards for a pod member (decision 8ec6b558).
 * OTHER is a member of Sales only and owns nothing. The discriminating rows,
 * each named by the admin read above: Brand and Bare (spaces OTHER is not
 * in), Launch (a pod-personal project of MEMBER that uses Sales) and Sales'
 * source edge to Brand. The member's read must name none of them.
 */
describe("workspaces.overview", () => {
  it("a member reads only their spaces, without projects or edges they may not see", async () => {
    const mine = await caller(OTHER).overview();
    expect(mine.map((s) => s.id)).toEqual([WS_SALES]);
    expect(mine[0]).toMatchObject({
      name: "Sales",
      memberCount: 2,
      entityCount: 3,
      kindCount: 2,
      linkedProjects: [],
      readsFrom: [],
      feeds: [],
    });
  });

  it("the owner of every space reads them all, with the project they own", async () => {
    const mine = await caller(MEMBER).overview();
    const sales = mine.find((s) => s.id === WS_SALES);
    expect(mine.map((s) => s.id)).toEqual(
      expect.arrayContaining([WS_SALES, WS_BRAND, WS_BARE])
    );
    expect(sales?.linkedProjects).toEqual([
      { id: P_LAUNCH, name: "Launch", colorSlot: 7 },
    ]);
    expect(sales?.readsFrom).toEqual([WS_BRAND]);
  });

  it("the whole-pod read still refuses a member", async () => {
    await expect(caller(OTHER).adminOverview()).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});
