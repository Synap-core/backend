/**
 * A template re-applied to a space that exists never widens who can use a kind
 * or a role that exists: through the real `reconcileWorkspaceFromDefinition`
 * and the real reach builders, on PGlite.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("../schema/index.js");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
  };
  return state;
});

vi.mock("../client-pg.js", async () => {
  const db = await h.init();
  // EventRepository speaks postgres-js `sql.unsafe(text, params)`.
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import {
  reconcileWorkspaceFromDefinition,
  type ReconcileOptions,
} from "./reconcile-workspace-from-definition.js";
import { ProfileRepository } from "../repositories/profile-repository.js";
import { podSharedEntityIdsForSpaces } from "./facet-visibility.js";
import { pgliteAllTablesDdl } from "../../../api/src/__tests__/pglite-ddl.js";

const q = async <T = any>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const OWNER = "owner-1";
const HOME = randomUUID();
const OTHER = randomUUID();
const PERSON = randomUUID();
const GUEST = randomUUID(); // shared role
const RECIPE = randomUUID(); // kind of OTHER only
const ALICE = randomUUID(); // wears `guest`

const DEFINITION = {
  profiles: [
    { slug: "guest", displayName: "Guest", profileKind: "role" },
    {
      slug: "recipe",
      displayName: "Recipe",
      scope: "shared",
      properties: [{ slug: "course", label: "Course", valueType: "text" }],
    },
  ],
  views: [
    { name: "Guests", type: "table", scopeProfileSlug: "guest" },
    { name: "Recipes", type: "table", scopeProfileSlug: "recipe" },
    { name: "Notes", type: "whiteboard" },
  ],
  layoutConfig: {
    sidebarItems: [
      { kind: "profile", profileSlug: "recipe", label: "Recipes" },
      { kind: "profile", profileSlug: "person", label: "People" },
    ],
  },
};

const apply = (over: Partial<ReconcileOptions> = {}) =>
  reconcileWorkspaceFromDefinition({
    workspaceId: HOME,
    userId: OWNER,
    definition: DEFINITION as never,
    accepted: "update",
    ...over,
  });

const share = (profileId: string, workspaceId: string) =>
  q(
    `insert into space_access (object_type, object_id, workspace_id) values ('profile', $1, $2)`,
    [profileId, workspaceId]
  );
const spacesOf = async (profileId: string) =>
  (
    await q<{ workspace_id: string }>(
      `select workspace_id from space_access where object_id = $1`,
      [profileId]
    )
  )
    .map((r) => r.workspace_id)
    .sort();
const scopeOf = async (id: string) =>
  (
    await q<{ scope: string }>(`select scope from profiles where id = $1`, [id])
  )[0]!.scope;
const readableInHome = async () =>
  (await podSharedEntityIdsForSpaces([HOME])).map((r) => r.id);
const viewNames = async () =>
  (
    await q<{ name: string }>(
      `select name from views where workspace_id = $1 order by name`,
      [HOME]
    )
  ).map((v) => v.name);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The composite keys the real tables have, and the writers' ON CONFLICT needs.
  await h.client!.exec(`
    create unique index if not exists profile_properties_pk on profile_properties (profile_id, property_def_id);
    create unique index if not exists space_access_pk on space_access (object_type, object_id, workspace_id);
  `);
}, 120_000);

beforeEach(async () => {
  await h.client!.exec(
    `delete from views; delete from entity_facets; delete from entities; delete from profile_properties;
     delete from property_defs; delete from space_access; delete from profiles; delete from workspaces;`
  );
  for (const [id, name] of [
    [HOME, "Home"],
    [OTHER, "Other"],
  ])
    await q(
      `insert into workspaces (id, name, owner_id, settings) values ($1, $2, $3, '{}'::jsonb)`,
      [id, name, OWNER]
    );
  const profile = (
    id: string,
    slug: string,
    kind: string,
    scope: string,
    workspaceId: string | null
  ) =>
    q(
      `insert into profiles (id, slug, display_name, scope, profile_kind, entity_scope, workspace_id, user_id, is_active, ui_hints)
       values ($1, $2, $2, $3, $4, 'pod', $5, $6, true, '{}'::jsonb)`,
      [id, slug, scope, kind, workspaceId, workspaceId ? OWNER : null]
    );
  await profile(PERSON, "person", "kind", "system", null);
  await profile(GUEST, "guest", "role", "shared", null);
  await profile(RECIPE, "recipe", "kind", "workspace", OTHER);
  await q(
    `insert into entities (id, profile_id, user_id, workspace_id, title) values ($1, $2, $3, null, 'Alice')`,
    [ALICE, PERSON, OWNER]
  );
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id, properties, metadata)
     values ($1, $2, $3, $4, null, '{}'::jsonb, '{}'::jsonb)`,
    [randomUUID(), ALICE, GUEST, OWNER]
  );
});

describe("a template re-applied to a space that exists", () => {
  it("leaves out a role taken away from the space: its records stay out of reach", async () => {
    await share(GUEST, HOME);
    // Not vacuous: with the role, the space does read the record.
    expect(await readableInHome()).toEqual([ALICE]);
    await q(`delete from space_access where object_id = $1`, [GUEST]);

    const report = await apply();

    expect(await spacesOf(GUEST)).toEqual([]);
    expect(await readableInHome()).toEqual([]);
    expect(report.profiles.leftOut).toContainEqual({
      slug: "guest",
      name: "Guest",
      reason: "not-in-this-space",
    });
  });

  it("leaves a kind limited to another space limited to it", async () => {
    const report = await apply();

    expect(await scopeOf(RECIPE)).toBe("workspace");
    expect(await spacesOf(RECIPE)).toEqual([]);
    expect(report.profiles.promoted).toEqual([]);
    expect(report.profiles.leftOut).toContainEqual({
      slug: "recipe",
      name: "Recipe",
      reason: "limited-to-a-space",
    });
    // Nor a second kind of the same name.
    expect(
      await q(`select id from profiles where slug = 'recipe'`)
    ).toHaveLength(1);
  });

  it("adds no view and no sidebar item on what it left out, and the rest lands", async () => {
    const report = await apply();

    expect(await viewNames()).toEqual(["Notes"]);
    expect(report.layout.sidebarItemsAdded).toHaveLength(1);
    expect(report.views.deferred).toEqual(["Guests", "Recipes"]);
  });

  it("a kind the space already uses still gets the template's new field and view", async () => {
    await q(`update profiles set scope = 'shared' where id = $1`, [RECIPE]);
    await share(RECIPE, HOME);

    const report = await apply();

    expect(report.properties.added).toEqual([
      { profile: "recipe", slug: "course" },
    ]);
    expect(await viewNames()).toEqual(["Notes", "Recipes"]);
    expect(await spacesOf(RECIPE)).toEqual([HOME]);
  });

  it("a dry run says the same and writes nothing", async () => {
    const report = await apply({ dryRun: true });
    expect(report.profiles.leftOut?.map((l) => l.slug)).toEqual([
      "guest",
      "recipe",
    ]);
    expect(await spacesOf(GUEST)).toEqual([]);
  });

  it("a kind created by the same pass is shared with the next space that declares it", async () => {
    const definition = {
      profiles: [{ slug: "dish", displayName: "Dish", scope: "shared" }],
    } as never;
    const createdInPass = new Set<string>();
    await apply({ definition, createdInPass });
    await apply({ definition, createdInPass, workspaceId: OTHER });
    const [dish] = await q<{ id: string }>(
      `select id from profiles where slug = 'dish'`
    );
    expect(await spacesOf(dish!.id)).toEqual([HOME, OTHER].sort());
  });
});

describe("a kind this pass creates", () => {
  const definition = {
    profiles: [{ slug: "dish", displayName: "Dish", scope: "shared" }],
  } as never;

  it("is stored with its space's use of it, or not at all", async () => {
    const share = vi
      .spyOn(ProfileRepository.prototype, "grantAccess")
      .mockRejectedValueOnce(new Error("connection reset"));
    await apply({ definition }).catch(() => undefined);
    share.mockRestore();

    const again = await apply({ definition });

    expect(again.profiles.leftOut).toBeUndefined();
    const dishes = await q<{ id: string }>(
      `select id from profiles where slug = 'dish'`
    );
    expect(dishes).toHaveLength(1);
    expect(await spacesOf(dishes[0]!.id)).toEqual([HOME]);
  });
});

describe("a first install onto a space", () => {
  it("shares the kinds and roles it declares, as a person asked", async () => {
    const report = await apply({ accepted: "install" });
    expect(report.profiles.leftOut).toBeUndefined();
    expect(await spacesOf(GUEST)).toEqual([HOME]);
    expect(await spacesOf(RECIPE)).toEqual([HOME, OTHER].sort());
    expect(await viewNames()).toEqual(["Guests", "Notes", "Recipes"]);
  });
});
