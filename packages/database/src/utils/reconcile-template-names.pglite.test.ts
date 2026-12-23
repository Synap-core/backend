/**
 * A template that renames its space, a kind and a view, and gives a kind its
 * type and its path, through the real `reconcileWorkspaceFromDefinition` on
 * PGlite. Rules out: a rename nobody accepted; a person's name overwritten; a
 * second view under the new name; a record with no value being given one.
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
  const sql = {
    unsafe: async (text: string, params?: unknown[]) =>
      (await h.client!.query(text, params ?? [])).rows,
  };
  return { db, sql, getDb: async () => db };
});

import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import { templateNamesOffered } from "./template-item-name.js";
import { pgliteAllTablesDdl } from "../../../api/src/__tests__/pglite-ddl.js";

const q = async <T = any>(sql: string, params?: unknown[]) =>
  (await h.client!.query<T>(sql, params)).rows;

const USER = "user-1";
const BEFORE = {
  workspaceName: "Builder",
  workspaceSubtype: "builder",
  profiles: [
    {
      slug: "devplane_app",
      displayName: "App",
      properties: [{ slug: "appStatus", label: "Status", valueType: "string" }],
    },
  ],
  views: [{ name: "Apps", type: "whiteboard" }],
};
const AFTER = {
  ...BEFORE,
  workspaceName: "Software",
  formerWorkspaceNames: ["Builder", "Dev"],
  profiles: [
    {
      slug: "devplane_app",
      displayName: "Software",
      formerNames: ["App"],
      lifecycle: {
        property: "stage",
        initialStatus: "idea",
        options: [
          { key: "idea", label: "Idea", category: "open" },
          { key: "live", label: "Live", category: "done" },
        ],
      },
      properties: [
        { slug: "appStatus", label: "Status", valueType: "string" },
        { slug: "stage", label: "Stage", valueType: "string" },
        {
          slug: "softwareType",
          label: "Type",
          valueType: "string",
          enumValues: ["website", "backend"],
        },
      ],
    },
  ],
  views: [{ name: "All software", formerNames: ["Apps"], type: "whiteboard" }],
};

let WS = "";
const run = (definition: unknown, opts: object = {}) =>
  reconcileWorkspaceFromDefinition({
    workspaceId: WS,
    userId: USER,
    definition: definition as never,
    ...opts,
  });
const spaceName = async () =>
  (
    await q<{ name: string }>(`select name from workspaces where id=$1`, [WS])
  )[0]!.name;
const kindName = async () =>
  (
    await q<{ display_name: string }>(
      `select display_name from profiles where slug='devplane_app'`
    )
  )[0]!.display_name;
const viewNames = async () =>
  (
    await q<{ name: string }>(
      `select name from views where workspace_id=$1 order by name`,
      [WS]
    )
  ).map((v) => v.name);

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  // The property link upsert's conflict target (the DDL carries no indexes).
  await h.client!.exec(
    `create unique index if not exists k_profile_properties_uniq on profile_properties (profile_id, property_def_id)`
  );
}, 120_000);

beforeEach(async () => {
  await q(`delete from views`);
  await q(`delete from profile_properties`);
  await q(`delete from property_defs`);
  await q(`delete from entities`);
  await q(`delete from profiles`);
  await q(`delete from workspaces`);
  WS = randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
     values ($1, 'Builder', $2, '{}'::jsonb, now(), now())`,
    [WS, USER]
  );
  await run(BEFORE);
});

describe("a template renames what it named", () => {
  it("a pass nobody accepted writes no name, and says what waits", async () => {
    const report = await run(AFTER);
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Builder",
      "App",
      ["Apps"], // and no second view under the new name
    ]);
    expect(templateNamesOffered(report)).toEqual([
      "space: Builder → Software",
      "kind: App → Software",
      "view: Apps → All software",
    ]);
  });

  it("an accepted update renames the space, the kind and the view, once", async () => {
    await run(AFTER, { applyNames: true });
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Software",
      "Software",
      ["All software"],
    ]);
    const again = await run(AFTER, { applyNames: true });
    expect(again.names ?? []).toEqual([]);
  });

  it("names the person chose stay, also when they put the old name back", async () => {
    await q(`update workspaces set name='Mon atelier' where id=$1`, [WS]);
    await q(`update profiles set display_name='Projet'`);
    await q(`update views set name='Ma liste'`);
    const kept = await run(AFTER, { applyNames: true });
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Mon atelier",
      "Projet",
      ["Ma liste"], // recognised by its stamp: no second one
    ]);
    expect(kept.names!.map((n) => n.outcome)).toEqual([
      "yours",
      "yours",
      "yours",
    ]);
  });

  it("the old name put back after the update is the person's", async () => {
    await run(AFTER, { applyNames: true });
    await q(`update workspaces set name='Builder' where id=$1`, [WS]);
    await q(`update profiles set display_name='App'`);
    await run(AFTER, { applyNames: true });
    expect([await spaceName(), await kindName()]).toEqual(["Builder", "App"]);
  });

  it("a name another space holds is left alone", async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
       values ($1, 'software', $2, '{}'::jsonb, now(), now())`,
      [randomUUID(), USER]
    );
    const report = await run(AFTER, { applyNames: true });
    expect(await spaceName()).toBe("Builder");
    expect(report.names).toContainEqual(
      expect.objectContaining({ what: "space", outcome: "taken" })
    );
  });

  it("an overlay never renames the space it sits on", async () => {
    const { workspaceSubtype: _s, ...overlay } = AFTER;
    await run(overlay, { applyNames: true });
    expect(await spaceName()).toBe("Builder");
  });
});

describe("a view that comes from another template", () => {
  it("is not made by a pass nobody accepted, which says it waits", async () => {
    const moved = {
      ...BEFORE,
      views: [
        ...BEFORE.views,
        { name: "Campaigns", type: "whiteboard", movedFrom: "marketing" },
      ],
    };
    expect(templateNamesOffered(await run(moved))).toEqual(["view: Campaigns"]);
    expect(await viewNames()).toEqual(["Apps"]);
    await run(moved, { applyNames: true });
    expect(await viewNames()).toEqual(["Apps", "Campaigns"]);
  });
});

describe("a type and a path arrive on a kind that has records", () => {
  it("adds both, previews the path, and leaves a record with no value as it is", async () => {
    const [kind] = await q<{ id: string }>(`select id from profiles`);
    const id = randomUUID();
    await q(
      `insert into entities (id, user_id, workspace_id, type, profile_id, title, properties, created_at, updated_at)
       values ($1, $2, $3, 'devplane_app', $4, 'Synap', '{"appStatus":"active"}'::jsonb, now(), now())`,
      [id, USER, WS, kind!.id]
    );
    const row = async () =>
      (await q(`select * from entities where id=$1`, [id]))[0];
    const before = await row();

    const preview = await run(AFTER, { dryRun: true });
    expect(preview.properties.lifecycles!.declared).toEqual([
      { profile: "devplane_app", property: "stage" },
    ]);

    const report = await run(AFTER, { applyNames: true });
    expect(report.properties.added.map((p) => p.slug)).toEqual([
      "stage",
      "softwareType",
    ]);
    expect(report.properties.lifecycles!.declared).toHaveLength(1);
    expect(await row()).toEqual(before);
  });
});
