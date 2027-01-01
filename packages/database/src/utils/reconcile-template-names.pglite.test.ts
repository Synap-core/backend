/**
 * A template that renames its space, a kind and a view, and gives a kind its
 * type and its path, through the real `reconcileWorkspaceFromDefinition` on
 * PGlite. Rules out: a rename nobody ticked; half of them written; a person's
 * name overwritten; another package's item renamed; a second view under the
 * new name; a record with no value being given one.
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
import {
  TEMPLATE_ITEMS_MAX,
  templateNamesOffered,
} from "./template-item-name.js";
import {
  applyTemplateNames,
  layoutAfterRename,
  readTemplateNames,
  rememberDeclinedItems,
} from "./template-names.js";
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
/** An apply somebody accepted; `start` is a pod start. */
const run = (definition: unknown, opts: object = {}) =>
  reconcileWorkspaceFromDefinition({
    workspaceId: WS,
    userId: USER,
    definition: definition as never,
    packageSlug: "builder",
    accepted: "install",
    ...opts,
  });
const start = (definition: unknown) => run(definition, { accepted: undefined });
const read = (template: object, packageSlug = "builder") =>
  readTemplateNames(h.db, { workspaceId: WS, packageSlug, template });
/** Everything offered, ticked. */
const accept = async (template: object) =>
  (
    await applyTemplateNames(
      h.db,
      (await read(template)).changes.filter((c) => c.outcome === "offered"),
      { userId: USER }
    )
  ).wrote;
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
  it("no pass writes a name: it says what waits, and makes no second view", async () => {
    const report = await run(AFTER);
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Builder",
      "App",
      ["Apps"],
    ]);
    expect(templateNamesOffered(report)).toEqual([
      "space: Builder → Software",
      "kind: App → Software",
      "view: Apps → All software",
    ]);
    // The template created the kind and the view, and nobody touched them:
    // ticked. This space it only adopted: the person's call.
    expect(report.names!.map((n) => n.suggested)).toEqual([false, true, true]);
    await q(
      `update workspaces set settings = jsonb_set(settings, '{template,builtByTemplate}', 'true')`
    );
    expect((await read(AFTER)).changes[0]!.suggested).toBe(true);
  });

  it("a no is remembered: offered again, never ticked for them, until they say yes", async () => {
    const before = (await read(AFTER)).changes;
    const view = before.find((c) => c.what === "view")!;
    expect(view.suggested).toBe(true);
    const offered = before.map((c) => ({ id: c.id, says: c.to }));
    await rememberDeclinedItems(h.db, WS, { offered, ticked: new Set() });
    // Every later pass leaves the memory alone.
    await run(AFTER);
    const next = {
      ...AFTER,
      views: [
        {
          name: "Everything",
          formerNames: ["Apps", "All software"],
          type: "whiteboard",
        },
      ],
    };
    expect(
      (await read(next)).changes.map((c) => [c.suggested, c.declined])
    ).toEqual([
      [false, true],
      [false, true],
      [false, true],
    ]);
    await rememberDeclinedItems(h.db, WS, {
      offered,
      ticked: new Set([view.id]),
    });
    expect(
      (await read(next)).changes.find((c) => c.what === "view")
    ).not.toHaveProperty("declined");
  });

  it("ticked, the space, the kind and the view are renamed, once", async () => {
    expect(await accept(AFTER)).toHaveLength(3);
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Software",
      "Software",
      ["All software"],
    ]);
    await run(AFTER);
    const after = await read(AFTER);
    expect([after.changes, after.settled.length]).toEqual([[], 3]);
    expect(await viewNames()).toEqual(["All software"]);
  });

  it("a renamed board keeps its menu entry and the opening board; the person's label stays", async () => {
    const layoutOf = (name: string) => ({
      defaultView: name,
      sidebarItems: [{ kind: "view", viewName: name, label: name }],
    });
    const V1 = { ...BEFORE, layoutConfig: layoutOf("Apps") };
    const V2 = { ...AFTER, layoutConfig: layoutOf("All software") };
    const layout = async () =>
      (
        await q(`select settings->'layout' as l from workspaces where id=$1`, [
          WS,
        ])
      )[0]!.l;
    await run(V1);
    await q(
      `update workspaces set settings = jsonb_set(settings, '{layout,defaultView}', '"Apps"')`
    );
    // The space's Home has the board's name, as Client work's does.
    await q(
      `insert into views (id, workspace_id, user_id, name, type, config, metadata) values ($1,$2,$3,'Apps','bento','{}','{"homeScope":"workspace"}')`,
      [randomUUID(), WS, USER]
    );
    const viewId = (await layout()).sidebarItems[0].viewId;
    expect(viewId).toBeTruthy();

    // Before the yes: the entry is the board's, not one they removed.
    const seen = await run(V2, { accepted: "update", dryRun: true });
    expect(
      Object.keys(seen.items.left).filter((k) => k.startsWith("menu:"))
    ).toEqual([]);
    expect(seen.layout.sidebarItemsAdded).toEqual([]);
    expect(seen.names!.map((n) => [n.what, n.menuFollows ?? false])).toEqual([
      ["space", false],
      ["kind", false],
      ["view", true],
    ]);

    await accept(V2);
    await run(V2, { accepted: "update" });
    expect(await layout()).toEqual({
      defaultView: "All software",
      sidebarItems: [
        {
          kind: "view",
          viewName: "All software",
          label: "All software",
          viewId,
        },
      ],
    });
  });

  it("only what names the board moves with it", () => {
    const item = (over: object) => ({
      kind: "view" as const,
      viewId: "v1",
      viewName: "Jobs",
      label: "Jobs",
      ...over,
    });
    const rename = { id: "v1", from: "Jobs", to: "Work" };
    const other = item({ viewId: "v2" });
    expect(
      layoutAfterRename(
        {
          defaultView: "Home",
          sidebarItems: [item({ label: "My jobs" }), other],
        },
        rename
      )
    ).toEqual({
      defaultView: "Home",
      sidebarItems: [item({ viewName: "Work", label: "My jobs" }), other],
    });
    const twin = { defaultView: "Jobs", sidebarItems: [other] };
    expect(layoutAfterRename(twin, rename, true)).toBe(twin);
  });

  it("all or none: one row renamed meanwhile undoes the others, and a new read works", async () => {
    const seen = (await read(AFTER)).changes;
    await q(`update views set name='Ma liste'`);
    await q(`delete from events`);
    let owed = 0;
    await expect(
      applyTemplateNames(h.db, seen, {
        userId: USER,
        owe: async () => ++owed,
      })
    ).rejects.toThrow(/Nothing was renamed/);
    expect([await spaceName(), await kindName()]).toEqual(["Builder", "App"]);
    // Nor is anything announced for a rename that was undone.
    expect([owed, await q(`select 1 from events`)]).toEqual([0, []]);
    await accept(AFTER);
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Software",
      "Software",
      ["Ma liste"],
    ]);
  });

  it("facts that cannot be recorded undo the renames too", async () => {
    await expect(
      applyTemplateNames(h.db, (await read(AFTER)).changes, {
        userId: USER,
        owe: async () => {
          throw new Error("no outbox");
        },
      })
    ).rejects.toThrow(/no outbox/);
    expect([await spaceName(), await kindName(), await viewNames()]).toEqual([
      "Builder",
      "App",
      ["Apps"],
    ]);
  });

  it("two updates at once: the second finds it done", async () => {
    const seen = (await read(AFTER)).changes;
    const [a, b] = await Promise.all([
      applyTemplateNames(h.db, seen, { userId: USER }),
      applyTemplateNames(h.db, seen, { userId: USER }),
    ]);
    expect(a.wrote.length + b.wrote.length).toBe(3);
    expect(await spaceName()).toBe("Software");
  });

  it("names the person chose are theirs, never offered", async () => {
    await q(`update workspaces set name='Mon atelier' where id=$1`, [WS]);
    await q(`update profiles set display_name='Projet'`);
    await q(`update views set name='Ma liste'`);
    await run(AFTER);
    expect(await viewNames()).toEqual(["Ma liste"]);
    expect((await read(AFTER)).changes.map((n) => n.outcome)).toEqual([
      "yours",
      "yours",
      "yours",
    ]);
  });

  it("reads the names of a list's first items only: each is compared with every row", async () => {
    const others = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ name: `Other ${i}` }));
    const offered = async (n: number) =>
      (await read({ views: [...others(n), ...AFTER.views] })).changes.length;
    expect(await offered(TEMPLATE_ITEMS_MAX - 1)).toBe(1);
    expect(await offered(TEMPLATE_ITEMS_MAX)).toBe(0);
  });

  it("an old name of the template the person picks AFTER the install is theirs", async () => {
    // Installed at the new names: nothing was ever renamed by an update.
    await q(`delete from views`);
    await q(`delete from profiles`);
    await q(
      `update workspaces set name='Software', settings='{}'::jsonb, package_slug=null where id=$1`,
      [WS]
    );
    await run(AFTER);
    await q(`update workspaces set name='Builder' where id=$1`, [WS]);
    await q(`update profiles set display_name='App'`);
    await q(`update views set name='Apps'`);
    expect((await read(AFTER)).changes.map((n) => n.outcome)).toEqual([
      "yours",
      "yours",
      "yours",
    ]);
  });

  it("a pod older than the stamps: offered, not ticked", async () => {
    await q(
      `update workspaces set settings = settings #- '{template,nameFromTemplate}'`
    );
    await q(`update profiles set ui_hints = '{}'::jsonb`);
    await q(`update views set metadata = '{}'::jsonb`);
    expect(
      (await read(AFTER)).changes.map((n) => [n.outcome, n.suggested])
    ).toEqual([
      ["offered", false],
      ["offered", false],
      ["offered", false],
    ]);
  });

  it("a start records no name, so an update never ticks the rename of a name the person may have given", async () => {
    // Made by the template, on a pod that did not record names yet.
    const old = async () => {
      await q(
        `update workspaces set settings = jsonb_set(settings #- '{template,nameFromTemplate}', '{template,builtByTemplate}', 'true')`
      );
      await q(`update profiles set ui_hints = ui_hints - 'nameFromCatalog'`);
      await q(`update views set metadata = metadata - 'nameFromTemplate'`);
    };
    const rows = async () => [
      // All but `at`, when a pass last bound the template: every start sets it.
      await q(`select name, settings #- '{template,at}' as s from workspaces`),
      await q(`select slug, display_name, ui_hints from profiles`),
      await q(`select id, name, metadata from views`),
    ];
    const ticked = async () =>
      (await read(AFTER)).changes.map((c) => [c.outcome, c.suggested]);
    await old();
    const before = await rows();
    await start(BEFORE);
    expect(await rows()).toEqual(before);
    expect(await ticked()).toEqual([
      ["offered", false],
      ["offered", false],
      ["offered", false],
    ]);
    // The start whose template already has the new names writes none either.
    await start(AFTER);
    expect(await ticked()).toEqual([
      ["offered", false],
      ["offered", false],
      ["offered", false],
    ]);
  });

  it("a name another space holds is left alone", async () => {
    await q(
      `insert into workspaces (id, name, owner_id, settings, created_at, updated_at)
       values ($1, 'software', $2, '{}'::jsonb, now(), now())`,
      [randomUUID(), USER]
    );
    expect((await read(AFTER)).changes[0]).toMatchObject({
      what: "space",
      outcome: "taken",
    });
  });

  it("a type's new name the space already uses for another type arrives unticked, and says so", async () => {
    const kind = async () =>
      (await read(AFTER)).changes.find((c) => c.what === "kind");
    expect(await kind()).toMatchObject({ outcome: "offered", suggested: true });
    expect(await kind()).not.toHaveProperty("sameName");
    const other = async (workspaceId: string) => {
      const id = randomUUID();
      await q(
        `insert into profiles (id, slug, display_name, scope, workspace_id, created_at, updated_at)
         values ($1, $2, ' software', 'workspace', $3, now(), now())`,
        [id, `mine-${id.slice(0, 4)}`, workspaceId]
      );
    };
    // Another space's own type is not seen here.
    await other(randomUUID());
    expect(await kind()).toMatchObject({ suggested: true });
    await other(WS);
    expect(await kind()).toMatchObject({
      outcome: "offered",
      suggested: false,
      sameName: true,
    });
  });

  it("another package renames nothing here, and a shared kind says who shares it", async () => {
    expect((await read(AFTER, "extension")).changes).toEqual([]);
    // Nor does the space's own template rename an extension's kind and view.
    await q(
      `update profiles set ui_hints = ui_hints || '{"nameFromPackage":"extension"}'::jsonb`
    );
    await q(
      `update views set metadata = metadata || '{"installedByPackage":"extension"}'::jsonb`
    );
    expect((await read(AFTER)).changes.map((n) => n.what)).toEqual(["space"]);
    expect((await read(AFTER, "extension")).changes.map((n) => n.what)).toEqual(
      ["kind", "view"]
    );

    const [kind] = await q<{ id: string }>(`select id from profiles`);
    await q(
      `insert into space_access (object_type, object_id, workspace_id, granted_at)
       values ('profile', $1, $2, now()), ('profile', $1, $3, now())`,
      [kind!.id, randomUUID(), randomUUID()]
    );
    expect((await read(AFTER, "extension")).changes[0]).toMatchObject({
      what: "kind",
      otherSpaces: 2,
      suggested: false,
    });
  });
});

describe("a view that comes from another template", () => {
  it("is not made by a pass that did not look where it is, which says it waits", async () => {
    const moved = {
      ...BEFORE,
      views: [
        ...BEFORE.views,
        { name: "Campaigns", type: "whiteboard", movedFrom: "marketing" },
      ],
    };
    expect(templateNamesOffered(await run(moved))).toEqual(["view: Campaigns"]);
    expect(await viewNames()).toEqual(["Apps"]);
    await run(moved, { movedViewsChecked: true });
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

    const report = await run(AFTER);
    expect(report.properties.added.map((p) => p.slug)).toEqual([
      "stage",
      "softwareType",
    ]);
    expect(report.properties.lifecycles!.declared).toHaveLength(1);
    expect(await row()).toEqual(before);
  });
});

describe("a template renames its Home bento", () => {
  const home = (name: string, blocks: unknown[] = []) =>
    q(
      `insert into views (id, workspace_id, user_id, name, type, config, metadata, created_at, updated_at)
       values ($1, $2, $3, $4, 'bento', $5::jsonb, '{"homeScope":"workspace"}'::jsonb, now(), now())`,
      [
        randomUUID(),
        WS,
        USER,
        name,
        JSON.stringify({ layout: "bento", blocks }),
      ]
    );
  const bentos = () =>
    q<{ name: string; config: { blocks: unknown[] } }>(
      `select name, config from views where workspace_id=$1 and type='bento'`,
      [WS]
    );
  const BLOCKS = [{ id: "b1", kind: "widget", widgetType: "x", pos: {} }];
  const RENAMED = {
    ...BEFORE,
    bentoViewName: "Money",
    formerBentoNames: ["Finance Command Center"],
  };

  it("ends with ONE bento named Money, its blocks kept", async () => {
    await home("Finance Command Center", BLOCKS);
    const report = await run(RENAMED);
    expect((await bentos()).map((b) => b.name)).toEqual([
      "Finance Command Center",
    ]);
    expect(templateNamesOffered(report)).toContain(
      "view: Finance Command Center → Money"
    );
    await accept(RENAMED);
    const after = await bentos();
    expect(after.map((b) => b.name)).toEqual(["Money"]);
    expect(after[0]!.config.blocks).toEqual(BLOCKS);
  });

  it("without the old name listed the bento is left as it is, and none is made", async () => {
    await home("Finance Command Center", BLOCKS);
    await run({ ...BEFORE, bentoViewName: "Money" });
    expect((await bentos()).map((b) => b.name)).toEqual([
      "Finance Command Center",
    ]);
  });

  it("a name a person's own view holds is never overwritten", async () => {
    await home("Finance Command Center", BLOCKS);
    await q(
      `insert into views (id, workspace_id, user_id, name, type, config, created_at, updated_at)
       values ($1, $2, $3, 'Money', 'table', '{}'::jsonb, now(), now())`,
      [randomUUID(), WS, USER]
    );
    await run(RENAMED);
    await accept(RENAMED);
    expect(await viewNames()).toEqual(
      ["Apps", "Finance Command Center", "Money"].sort()
    );
  });

  it("a name the person gave the bento is theirs", async () => {
    await home("My money", BLOCKS);
    await run(RENAMED);
    await accept(RENAMED);
    expect((await bentos()).map((b) => b.name)).toEqual(["My money"]);
  });
});

describe("a kind its template renamed is still found by the name it had", () => {
  // Rules out: search, classify and capture losing a kind the moment its
  // template renames it ("Show my apps" finds nothing once it is "Software").
  it("the replaced name joins its synonyms, once, and never its own name", async () => {
    const synonyms = async () =>
      (
        await q<{ synonyms: string[] | null }>(
          `select synonyms from profiles where slug='devplane_app'`
        )
      )[0]!.synonyms;
    expect(await synonyms()).toBeNull();
    await accept(AFTER);
    expect(await kindName()).toBe("Software");
    expect(await synonyms()).toEqual(["App"]);
    // A second rename keeps both words, each once.
    const again = {
      ...AFTER,
      profiles: [
        {
          ...AFTER.profiles[0]!,
          displayName: "Product",
          formerNames: ["App", "Software"],
        },
      ],
    };
    await accept(again);
    expect(await kindName()).toBe("Product");
    expect(await synonyms()).toEqual(["App", "Software"]);
  });
});
