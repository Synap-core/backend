/**
 * What a template gave a space (`settings.templateGiven`), written by the REAL
 * re-sync on PGlite.
 *
 * Rows rule out: a removed item dropped from the record, so that it reads as
 * new; an item an older space lacks listed as given or as new; a new item of a
 * later version read as removed; one extension's record written over another's.
 * And (founder, 23 Dec 2026) a start that changes anything but new types and
 * new fields, an accepted update that brings back a removal or widens who
 * reaches a type without its own yes.
 * What a birth records: `layer-one.records-birth.pglite.test.ts` (@synap/api).
 */
import { describe, it, expect, vi, beforeAll } from "vitest";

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

vi.mock("@synap/storage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/storage")>()),
  storage: {
    upload: async (key: string, content: string | Buffer) => ({
      url: `mem://${key}`,
      path: key,
      size: String(content).length,
    }),
    buildPath: (u: string, k: string, id: string, ext: string) =>
      `${u}/${k}/${id}.${ext}`,
  },
}));

import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { ProfileRepository } from "../repositories/profile-repository.js";
import { eventRepository } from "../repositories/event-repository.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { ViewRepository } from "../repositories/view-repository.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import {
  answerTemplateItems,
  AUTOMATIONS_LISTED,
  TEMPLATE_RECORD_KINDS,
  templateItemKey as key,
  templateWaits,
  type TemplateGiven,
} from "./template-given.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;

const USER = "00000000-0000-4000-8000-0000000000aa";

beforeAll(async () => {
  await h.init();
  for (const value of Object.values(schema)) {
    if (value instanceof PgTable) {
      try {
        await h.client!.exec(pgliteTableDdl(value));
      } catch {
        // A table PGlite cannot express is not one this path writes.
      }
    }
  }
  await q(`insert into users (id, email) values ($1, 'u@x.test')`, [USER]);
}, 120_000);

const field = (slug: string) => ({
  slug,
  label: slug,
  valueType: "string",
});
const stage = (...states: Array<[string, string]>) => ({
  slug: "stage",
  label: "Stage",
  valueType: "string",
  enumValues: states.map(([k]) => k),
  enumOptions: states.map(([k, label]) => ({ key: k, label })),
});
const template = (
  kind: string,
  extra: { fields?: string[]; states?: Array<[string, string]> } = {}
) => ({
  profiles: [
    {
      slug: kind,
      displayName: kind,
      properties: [
        field("name"),
        ...(extra.fields ?? []).map(field),
        stage(...(extra.states ?? [["open", "Open"]])),
      ],
    },
  ],
  views: [{ name: `${kind} list`, type: "table", scopeProfileSlug: kind }],
  bentoLayout: [
    { widgetType: "clock", pos: { x: 0, y: 0, w: 2, h: 2 }, config: {} },
  ],
  layoutConfig: { sidebarItems: [{ kind: "profile", profileSlug: kind }] },
});

let n = 0;
async function space(): Promise<string> {
  const id = globalThis.crypto.randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, settings) values ($1,$2,$3,'{}'::jsonb)`,
    [id, `Space ${++n}`, USER]
  );
  return id;
}
/** A pass; with no `accepted`, a pod start. */
const pass = (
  workspaceId: string,
  definition: unknown,
  opts: { accepted?: "update" | "install"; by?: string } = {}
) =>
  reconcileWorkspaceFromDefinition({
    workspaceId,
    userId: USER,
    definition: definition as never,
    installedByPackage: opts.by ?? "tpl",
    accepted: opts.accepted,
  });
async function recordOf(id: string, by = "tpl"): Promise<TemplateGiven> {
  const [row] = await q<{ r: TemplateGiven }>(
    `select settings->'templateGiven'->$2::text as r from workspaces where id = $1`,
    [id, by]
  );
  return row!.r;
}
/** The kinds of key the first software kept, which wrote no `knows`. */
const FIRST = ["kind", "field", "state", "view", "home", "menu"];
/** The record as that software would have written it. */
async function asFirstWritten(id: string): Promise<void> {
  const { given } = await recordOf(id);
  const kept = Object.fromEntries(
    Object.entries(given).filter(([k]) => FIRST.includes(k.split(":")[0]!))
  );
  await q(
    `update workspaces set settings = jsonb_set(settings, '{templateGiven,tpl}', $2::jsonb) where id = $1`,
    [id, JSON.stringify({ given: kept, unsure: [] })]
  );
}
/** Taken away as the app does it: both doors write through these. */
const dropField = async (kind: string, slug: string) => {
  const [def] = await q<{ id: string }>(
    `select d.id from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = $2`,
    [kind, slug]
  );
  await new PropertyDefRepository(h.db as never).delete(def!.id);
};
const dropViews = async (id: string, type?: string) => {
  const repo = new ViewRepository(h.db as never, eventRepository);
  for (const v of await q<{ id: string }>(
    `select id from views where workspace_id = $1 and ($2::text is null or type = $2)`,
    [id, type ?? null]
  ))
    await repo.delete(v.id, USER);
};

const fields = async (kind: string) =>
  (
    await q<{ slug: string }>(
      `select distinct d.slug from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 order by 1`,
      [kind]
    )
  ).map((r) => r.slug);

/** Every row of every table, without what a write only touches. */
async function wholeDatabase(): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const value of Object.values(schema)) {
    if (!(value instanceof PgTable)) continue;
    const { name } = getTableConfig(value);
    if (name === "events" || name === "event_outbox") continue;
    const rows = await q<Record<string, unknown>>(
      `select * from "${name}"`
    ).catch(() => []);
    for (const row of rows) {
      const { updated_at: _at, ...rest } = row;
      const settings = rest.settings as Record<string, unknown> | undefined;
      if (name === "workspaces" && settings) {
        const { templateGiven: _r, ...kept } = settings;
        rest.settings = kept;
      }
      out.set(`${name}:${JSON.stringify(rest)}`, name);
    }
  }
  return out;
}

describe("what a template gave a space", () => {
  it("an install lists every item it brings, states with their labels", async () => {
    const id = await space();
    await pass(id, template("alpha", { fields: ["note"] }), {
      accepted: "install",
    });
    expect(await recordOf(id)).toEqual({
      given: {
        [key.kind("alpha")]: "",
        [key.field("alpha", "name")]: "",
        [key.field("alpha", "note")]: "",
        [key.field("alpha", "stage")]: "",
        [key.state("alpha", "stage", "open")]: "Open",
        [key.view("alpha list")]: "",
        [key.home("clock:{}")]: "",
        [key.menu("profile:alpha")]: "",
        [AUTOMATIONS_LISTED]: "",
      },
      unsure: [],
      knows: TEMPLATE_RECORD_KINDS,
    });
  });

  it("a field the person deleted stays listed after a start", async () => {
    const id = await space();
    const t = template("bravo", { fields: ["note"] });
    await pass(id, t, { accepted: "install" });
    await dropField("bravo", "note");
    await pass(id, t);
    await pass(id, t, { accepted: "update" });
    expect((await recordOf(id)).given).toHaveProperty([
      key.field("bravo", "note"),
    ]);
    expect(await fields("bravo")).toEqual(["name", "stage"]);
  });

  it("on a space older than the record, what it lacks is unsure, and what a later version adds is new", async () => {
    const id = await space();
    const v1 = template("charlie", { fields: ["note"] });
    await pass(id, v1, { accepted: "install" });
    await dropField("charlie", "note");
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );

    await pass(id, v1);
    const first = await recordOf(id);
    expect(first.unsure).toEqual([key.field("charlie", "note")]);
    expect(first.given).not.toHaveProperty([key.field("charlie", "note")]);
    expect(first.given).toHaveProperty([key.field("charlie", "name")]);

    await pass(id, template("charlie", { fields: ["note", "size"] }));
    const later = await recordOf(id);
    expect(later.given).toHaveProperty([key.field("charlie", "size")]);
    expect(later.unsure).toEqual([key.field("charlie", "note")]);
    expect(await fields("charlie")).toEqual(["name", "size", "stage"]);
  });

  it("a label the person changed is not recorded as the template's", async () => {
    const id = await space();
    await pass(id, template("delta"), { accepted: "install" });
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );
    await q(
      `update property_defs set constraints = jsonb_set(constraints, '{enumOptions,0,label}', '"Mine"') where slug = 'stage' and profile_id in (select id from profiles where slug = 'delta')`
    );
    await pass(id, template("delta"));
    expect(
      (await recordOf(id)).given[key.state("delta", "stage", "open")]
    ).toBe("");
  });

  it("two extensions on one space keep separate lists", async () => {
    const id = await space();
    await pass(id, template("echo"), { accepted: "install", by: "one" });
    await pass(id, template("foxtrot"), { accepted: "install", by: "two" });
    expect((await recordOf(id, "one")).given).toHaveProperty([
      key.kind("echo"),
    ]);
    expect((await recordOf(id, "two")).given).toHaveProperty([
      key.kind("foxtrot"),
    ]);
    expect((await recordOf(id, "two")).given).not.toHaveProperty([
      key.kind("echo"),
    ]);
  });

  it("a kind of another space stays unsure, start after start: it was never given here", async () => {
    const other = await space();
    const id = await space();
    await pass(other, template("hotel"), { accepted: "install", by: "theirs" });
    for (const start of [1, 2, 3]) {
      await pass(id, template("hotel"));
      const { given, unsure } = await recordOf(id);
      expect(unsure, `start ${start}`).toContain(key.kind("hotel"));
      expect(
        Object.keys(given).filter(
          (k) => k.includes("hotel.") || k === key.kind("hotel")
        ),
        `start ${start}`
      ).toEqual([]);
    }

    // The same on a space the pod knows already.
    const known = await space();
    await pass(known, template("india"), { accepted: "install" });
    for (const start of [1, 2, 3]) {
      await pass(known, template("hotel"));
      expect((await recordOf(known)).unsure, `start ${start}`).toContain(
        key.kind("hotel")
      );
    }
  });

  it("a removed view stays known when the template renames it, with its Home block and menu item", async () => {
    const id = await space();
    const named = (name: string, formerNames?: string[]) => ({
      ...template("juliet"),
      views: [{ name, formerNames, type: "table", scopeProfileSlug: "juliet" }],
      bentoLayout: [],
      bentoViewBlocks: [{ viewName: name, pos: { x: 0, y: 0, w: 2, h: 2 } }],
      layoutConfig: { sidebarItems: [{ kind: "view", viewName: name }] },
    });
    await pass(id, named("Apps"), { accepted: "install" });
    const before = await recordOf(id);
    for (const k of [
      key.view("Apps"),
      key.homeView("Apps"),
      key.menuView("Apps"),
    ])
      expect(before.given).toHaveProperty([k]);

    // Deleted, then made again by hand: another row, the same item.
    await dropViews(id, "table");
    await pass(id, named("Apps"));
    expect(Object.keys((await recordOf(id)).given).sort()).toEqual(
      Object.keys(before.given).sort()
    );

    await dropViews(id, "table");
    await pass(id, named("All software", ["Apps"]));
    const after = await recordOf(id);
    for (const k of [
      key.view("All software"),
      key.homeView("All software"),
      key.menuView("All software"),
    ])
      expect(after.given).toHaveProperty([k]);
    expect(Object.keys(after.given).filter((k) => k.includes("Apps"))).toEqual(
      []
    );
    expect(after.unsure).toEqual([]);
  });

  it("a removed view renamed twice stays known, whether or not a pass ran between the two", async () => {
    const named = (name: string, formerNames?: string[]) => ({
      views: [{ name, formerNames, type: "whiteboard" }],
    });
    for (const between of [true, false]) {
      const id = await space();
      await pass(id, named("Apps"), { accepted: "install" });
      const drop = () => dropViews(id);
      await drop();
      if (between) {
        await pass(id, named("Software", ["Apps"]));
        await drop();
      }
      await pass(id, named("All software", ["Software", "Apps"]));
      expect(await recordOf(id)).toEqual({
        given: { [key.view("All software")]: "", [AUTOMATIONS_LISTED]: "" },
        unsure: [],
        knows: TEMPLATE_RECORD_KINDS,
      });
    }
  });

  it("a record that never kept links says nothing of a missing one: asked, and only a yes brings it", async () => {
    const def = (kind: string, more: object = {}) => ({
      profiles: [
        { slug: kind, displayName: kind, properties: [field("name")] },
      ],
      relationDefs: [{ slug: `${kind}_of`, displayName: "Of" }],
      entityLinks: [
        {
          sourceProfileSlug: kind,
          targetProfileSlug: kind,
          type: `${kind}_of`,
        },
      ],
      ...more,
    });
    for (const [kind, start] of [
      ["first-record", false],
      ["first-record-started", true],
    ] as const) {
      const link = key.link(`${kind}->${kind}:${kind}_of`);
      const links = async () =>
        (
          await q(
            `select 1 from profile_relations r join profiles p on p.id = r.source_profile_id where p.slug = $1`,
            [kind]
          )
        ).length;
      const id = await space();
      await pass(id, def(kind), { accepted: "install" });
      await asFirstWritten(id);
      await q(
        `delete from profile_relations r using profiles p where p.id = r.source_profile_id and p.slug = $1`,
        [kind]
      );
      if (start) await pass(id, def(kind));

      // A kind of key it did keep still tells a new item from a removed one.
      const next = def(kind, { views: [{ name: "New", type: "whiteboard" }] });
      const report = await pass(id, next, { accepted: "update" });
      expect(await links()).toBe(0);
      expect(report.items.left[link]?.why).toBe("unsure");
      expect(report.views.added).toEqual(["New"]);

      await answerTemplateItems(h.db, {
        workspaceId: id,
        packageSlug: "tpl",
        left: report.items.left,
        ticked: (one) => one === link,
      });
      await pass(id, next, { accepted: "update" });
      expect(await links()).toBe(1);
      expect((await recordOf(id)).knows).toEqual(TEMPLATE_RECORD_KINDS);
    }
  });

  it("a dry run records nothing", async () => {
    const id = await space();
    await reconcileWorkspaceFromDefinition({
      workspaceId: id,
      userId: USER,
      definition: template("golf") as never,
      installedByPackage: "tpl",
      dryRun: true,
    });
    expect(await recordOf(id)).toBeNull();
  });
});

describe("a pod start asks first", () => {
  /**
   * The next version differs from the first in every row at once. Types are
   * the pod's, so each test brings its own (`added`).
   */
  const versions = (added: string) => {
    const V1 = {
      ...template("mike", { fields: ["note"] }),
      workspaceCapabilities: ["one"],
    };
    const V2 = {
      ...V1,
      workspaceCapabilities: ["two"],
      profiles: [
        ...template("mike", {
          fields: ["note", "size"],
          states: [
            ["open", "Opened"],
            ["won", "Won"],
          ],
        }).profiles,
        {
          slug: added,
          displayName: added,
          properties: [field("name")],
        },
      ],
      views: [...V1.views, { name: "Second list", type: "whiteboard" }],
      bentoLayout: [
        ...V1.bentoLayout,
        { widgetType: "notes", pos: { x: 2, y: 0, w: 2, h: 2 }, config: {} },
      ],
      layoutConfig: {
        sidebarItems: [
          ...V1.layoutConfig.sidebarItems,
          { kind: "profile", profileSlug: added },
        ],
      },
      documents: [{ slug: "guide", title: "Guide", content: "# Guide" }],
    };
    return { V1, V2 };
  };

  it("adds the new type and the new field, and touches nothing else in the database", async () => {
    const { V1, V2 } = versions("november");
    const id = await space();
    await pass(id, V1, { accepted: "install" });
    const before = await wholeDatabase();
    const report = await pass(id, V2);
    const after = await wholeDatabase();

    expect([...before.keys()].filter((k) => !after.has(k))).toEqual([]);
    const added = [...after].filter(([k]) => !before.has(k)).map(([, t]) => t);
    expect([...new Set(added)].sort()).toEqual([
      "profile_properties",
      "profiles",
      "property_defs",
    ]);
    expect(await fields("mike")).toEqual(["name", "note", "size", "stage"]);
    expect(await fields("november")).toEqual(["name"]);
    // And says what waits, so its version is not recorded as reached.
    const waits = templateWaits(report).join("\n");
    for (const line of [
      "Space setting",
      "States of",
      "Won",
      "Second list",
      "notes",
      "Menu item",
      "Guide",
    ])
      expect(waits).toContain(line);
  });

  it("the accepted update then brings the rest", async () => {
    const { V1, V2 } = versions("papa");
    const id = await space();
    await pass(id, V1, { accepted: "install" });
    await pass(id, V2);
    const report = await pass(id, V2, { accepted: "update" });
    expect(templateWaits(report)).toEqual([]);
    expect(report.views.added).toEqual(["Second list"]);
    expect(report.documents.added).toEqual(["guide"]);
    expect(report.home.blocksAdded).toHaveLength(1);
    expect(report.layout.sidebarItemsAdded).toHaveLength(1);
    expect((await pass(id, V2)).waiting).toEqual([]);
  });

  /** `V2` changes what is said about fields and links the space already has. */
  const said = (kind: string) => {
    const person = { slug: "owner", label: "Owner", valueType: "entity_id" };
    const amount = { slug: "amount", label: "Amount", valueType: "number" };
    const type = (extra: unknown[], more = {}) => ({
      slug: kind,
      displayName: kind,
      properties: extra,
      ...more,
    });
    const link = {
      sourceProfileSlug: kind,
      targetProfileSlug: kind,
      type: "follows",
    };
    const relationDefs = [{ slug: "follows", displayName: "Follows" }];
    return {
      V1: { profiles: [type([person, amount])] },
      V2: {
        profiles: [
          type(
            [
              { ...person, targetProfileSlug: kind, relation: "follows" },
              { ...amount, role: "amount" },
            ],
            { presentation: { family: "record" } }
          ),
        ],
        relationDefs,
        entityLinks: [link],
      },
    };
  };

  it("a look, a role, a target and a link on what the space has are said and wait, and one yes brings them", async () => {
    const { V1, V2 } = said("quebec");
    const id = await space();
    await pass(id, V1, { accepted: "install" });
    const before = await wholeDatabase();
    const start = await pass(id, V2);
    expect([...(await wholeDatabase()).keys()].sort()).toEqual(
      [...before.keys()].sort()
    );
    const changes = [
      'How "quebec" looks',
      '"Amount" (quebec) is its amount',
      '"Owner" (quebec) points to "quebec"',
    ];
    expect(templateWaits(start).sort()).toEqual(
      [
        ...changes,
        'Link "quebec" to "quebec" (Follows)',
        'Kind of link "Follows"',
      ].sort()
    );

    // Everything the yes writes is on the page before it.
    const shown = await reconcileWorkspaceFromDefinition({
      workspaceId: id,
      userId: USER,
      definition: V2 as never,
      installedByPackage: "tpl",
      accepted: "update",
      dryRun: true,
    });
    expect(shown.entityLinks.added).toEqual(["quebec->quebec:follows"]);
    expect(shown.alsoChanged.sort()).toEqual(
      [
        ...changes,
        '"Owner" (quebec) links records ("Follows")',
        'Kind of link "Follows"',
      ].sort()
    );

    await pass(id, V2, { accepted: "update" });
    expect(
      await q(
        `select d.slug, d.target_profile_id = p.id as aimed, d.relation_def_id is not null as linked, pp.semantic_role as role
         from property_defs d join profiles p on p.id = d.profile_id
         join profile_properties pp on pp.property_def_id = d.id
         where p.slug = 'quebec' order by 1`
      )
    ).toEqual([
      { slug: "amount", aimed: null, linked: false, role: "amount" },
      { slug: "owner", aimed: true, linked: true, role: null },
    ]);
    expect(templateWaits(await pass(id, V2))).toEqual([]);
  });

  it("a link comes alone only with a new type or a new field", async () => {
    const link = (
      sourceProfileSlug: string,
      targetProfileSlug: string,
      type: string
    ) => ({ sourceProfileSlug, targetProfileSlug, type });
    const type = (slug: string, properties: unknown[] = [field("name")]) => ({
      slug,
      displayName: slug,
      properties,
    });
    const id = await space();
    await pass(
      id,
      { profiles: [type("romeo"), type("sierra")] },
      { accepted: "install" }
    );
    const start = await pass(id, {
      profiles: [
        type("romeo", [
          field("name"),
          {
            slug: "lead",
            label: "Lead",
            valueType: "entity_id",
            relation: "led_by",
          },
        ]),
        type("sierra"),
        type("tango"),
      ],
      relationDefs: ["near", "led_by", "about"].map((slug) => ({
        slug,
        displayName: slug,
      })),
      entityLinks: [
        link("romeo", "sierra", "near"),
        link("romeo", "sierra", "led_by"),
        link("tango", "romeo", "about"),
      ],
    });
    expect(start.entityLinks.added.sort()).toEqual([
      "romeo->sierra:led_by",
      "tango->romeo:about",
    ]);
    expect(templateWaits(start).sort()).toEqual([
      'Kind of link "near"',
      'Link "romeo" to "sierra" (near)',
    ]);
  });

  it("a dry run says every Home block, menu item, setting and brief change the yes writes", async () => {
    const { V1, V2 } = versions("uniform");
    const id = await space();
    await pass(id, V1, { accepted: "install" });
    const whole = {
      ...V2,
      onboarding: { purpose: "Sell more" },
      workspaceSubtype: "sales",
      bentoViewBlocks: [
        { viewName: "Second list", pos: { x: 0, y: 2, w: 2, h: 2 } },
      ],
    };
    const shown = await reconcileWorkspaceFromDefinition({
      workspaceId: id,
      userId: USER,
      definition: whole as never,
      installedByPackage: "tpl",
      accepted: "update",
      dryRun: true,
    });
    expect(shown.alsoChanged.sort()).toEqual([
      'Home block "Second list"',
      'Home block "notes"',
      'Menu item "uniform"',
      'Space setting "Workspace capabilities": two',
      'Space setting "Workspace subtype": sales',
      "The space's brief: Purpose",
    ]);
    const done = await pass(id, whole, { accepted: "update" });
    expect(done.home.blocksAdded).toHaveLength(2);
    expect(done.alsoChanged.sort()).toEqual(shown.alsoChanged.sort());
  });

  it("a type, a view, a Home block and a menu item the person removed stay removed, and a tick brings one back", async () => {
    const id = await space();
    const t = template("oscar", { fields: ["note"] });
    await pass(id, t, { accepted: "install" });
    await dropField("oscar", "note");
    await dropViews(id, "table");
    await q(
      `update views set config = '{"layout":"bento","blocks":[]}'::jsonb where workspace_id = $1`,
      [id]
    );
    await q(
      `update workspaces set settings = jsonb_set(settings, '{layout,sidebarItems}', '[]') where id = $1`,
      [id]
    );
    await pass(id, t);
    const report = await pass(id, t, { accepted: "update" });
    expect(await fields("oscar")).toEqual(["name", "stage"]);
    expect(
      Object.entries(report.items.left)
        .map(([k, { why }]) => `${why} ${k.split(":")[0]}`)
        .sort()
    ).toEqual([
      "removed field",
      "removed home",
      "removed menu",
      "removed view",
    ]);
    expect(templateWaits(report)).toEqual([]);

    await answerTemplateItems(h.db, {
      workspaceId: id,
      packageSlug: "tpl",
      left: report.items.left,
      ticked: (k) => k === key.field("oscar", "note"),
    });
    await pass(id, t, { accepted: "update" });
    expect(await fields("oscar")).toEqual(["name", "note", "stage"]);
    expect(
      await q(
        `select id from views where workspace_id = $1 and type = 'table'`,
        [id]
      )
    ).toEqual([]);
  });

  it("a new board on a type the person deleted is left out, and the rest of the update lands", async () => {
    const id = await space();
    const kept = { slug: "victor", displayName: "victor", properties: [] };
    const gone = { slug: "whiskey", displayName: "whiskey", properties: [] };
    const V1 = { profiles: [kept, gone] };
    await pass(id, V1, { accepted: "install" });
    const [row] = await q<{ id: string }>(
      `select id from profiles where slug = 'whiskey'`
    );
    await new ProfileRepository(h.db as never).delete(row!.id);

    const V2 = {
      ...V1,
      views: [
        { name: "Gone board", type: "kanban", scopeProfileSlug: "whiskey" },
        // On a type no template of the pod declares any more.
        { name: "Lost board", type: "kanban", scopeProfileSlug: "nowhere" },
        { name: "Kept board", type: "kanban", scopeProfileSlug: "victor" },
      ],
      layoutConfig: {
        sidebarItems: [
          { kind: "profile", profileSlug: "whiskey" },
          { kind: "profile", profileSlug: "victor" },
        ],
      },
    };
    await pass(id, V2);
    const report = await pass(id, V2, { accepted: "update" });
    expect(report.views).toMatchObject({
      added: ["Kept board"],
      deferred: ["Gone board", "Lost board"],
    });
    expect(report.notAdded).toEqual([
      'View "Gone board": it shows "whiskey", which this space does not use',
      'View "Lost board": it shows "Nowhere", which this space does not use',
    ]);
    // The steps after the views ran too.
    expect(report.layout.sidebarItemsAdded).toEqual(["profile:victor"]);
    expect(templateWaits(report)).toEqual([]);
    expect(
      await q(`select id from profiles where slug = 'whiskey' and is_active`)
    ).toEqual([]);
  });

  describe("the states of a type", () => {
    type State = [string, string];
    const deal = (kind: string, states: State[], initialStatus?: string) => ({
      profiles: [
        {
          slug: kind,
          displayName: "Deal",
          properties: [
            initialStatus
              ? {
                  ...field("stage"),
                  label: "Stage",
                  enumValues: states.map(([k]) => k),
                }
              : stage(...states),
          ],
          ...(initialStatus
            ? {
                lifecycle: {
                  property: "stage",
                  options: states.map(([key, label]) => ({
                    key,
                    label,
                    category: key === "won" ? "done" : "open",
                  })),
                  initialStatus,
                },
              }
            : {}),
        },
      ],
    });
    const V1: State[] = [
      ["open", "Open"],
      ["sent", "Proposal sent"],
      ["lost", "Lost"],
      ["won", "Won"],
    ];
    const statesOf = async (kind: string): Promise<State[]> => {
      const [row] = await q<{ o: Array<{ key: string; label: string }> }>(
        `select constraints->'enumOptions' as o from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = 'stage'`,
        [kind]
      );
      return row!.o.map((o) => [o.key, o.label]);
    };
    /** The person's hand: the whole list, as they left it. */
    const leaves = (kind: string, states: State[]) =>
      q(
        `update property_defs d set constraints = $2::jsonb from profiles p
         where p.id = d.profile_id and p.slug = $1 and d.slug = 'stage'`,
        [
          kind,
          JSON.stringify({
            enum: states.map(([k]) => k),
            enumOptions: states.map(([key, label]) => ({ key, label })),
          }),
        ]
      );
    const MINE: State[] = [
      ["open", "Open"],
      ["sent", "Quote sent"],
      ["mine", "Waiting for signature"],
      ["won", "Won"],
    ];

    it("a renamed one, one they added and one they removed stay; a new one goes beside its neighbour", async () => {
      const id = await space();
      await pass(id, deal("xray", V1), { accepted: "install" });
      await leaves("xray", MINE);
      const V2 = deal("xray", [
        ["open", "To qualify"],
        ["sent", "Offer sent"],
        ["call", "Call planned"],
        ["lost", "Lost"],
        ["won", "Won"],
      ]);
      const start = await pass(id, V2);
      expect(await statesOf("xray")).toEqual(MINE);
      expect(templateWaits(start).sort()).toEqual([
        'State "Call planned" (Deal)',
        'States of "Stage" (Deal)',
      ]);

      const report = await pass(id, V2, { accepted: "update" });
      const after: State[] = [
        ["open", "To qualify"],
        ["sent", "Quote sent"],
        ["call", "Call planned"],
        ["mine", "Waiting for signature"],
        ["won", "Won"],
      ];
      expect(await statesOf("xray")).toEqual(after);
      expect(report.items.left).toEqual({
        [key.statePart("label", "xray", "stage", "sent")]: {
          why: "edited",
          label: 'State "Quote sent" (Deal) becomes "Offer sent"',
          now: "Quote sent",
        },
        [key.state("xray", "stage", "lost")]: {
          why: "removed",
          label: 'State "Lost" (Deal)',
        },
      });
      // Theirs for sure: nothing waits, and nothing moves again.
      expect(templateWaits(report)).toEqual([]);
      expect((await pass(id, V2)).waiting).toEqual([]);
      expect(await statesOf("xray")).toEqual(after);

      await answerTemplateItems(h.db, {
        workspaceId: id,
        packageSlug: "tpl",
        left: report.items.left,
        ticked: () => true,
      });
      await pass(id, V2, { accepted: "update" });
      expect(await statesOf("xray")).toEqual([
        ["open", "To qualify"],
        ["sent", "Offer sent"],
        ["call", "Call planned"],
        ["lost", "Lost"],
        ["mine", "Waiting for signature"],
        ["won", "Won"],
      ]);
    });

    it("a plain list of states nobody and nothing changed is no change", async () => {
      const id = await space();
      const plain = {
        profiles: [
          {
            slug: "plain",
            displayName: "Deal",
            properties: [{ ...field("stage"), enumValues: ["open", "won"] }],
          },
        ],
      };
      await pass(id, plain, { accepted: "install" });
      expect((await pass(id, plain)).waiting).toEqual([]);
      expect(
        (await pass(id, plain, { accepted: "update" })).properties.enumsUpdated
      ).toEqual([]);
    });

    it("on a space older than the record, a label that differs and a state that lacks are asked once", async () => {
      const id = await space();
      await pass(id, deal("yankee", V1), { accepted: "install" });
      await leaves("yankee", MINE);
      await q(
        `update workspaces set settings = settings - 'templateGiven' where id = $1`,
        [id]
      );
      const t = deal("yankee", V1);
      await pass(id, t);
      const report = await pass(id, t, { accepted: "update" });
      expect(await statesOf("yankee")).toEqual(MINE);
      expect(templateWaits(report).sort()).toEqual([
        'State "Lost" (Deal)',
        'State "Quote sent" (Deal) becomes "Proposal sent"',
      ]);
    });

    it("a category or a colour the person changed stays; one they did not touch follows; with no record it is asked", async () => {
      const option = (category: string, tone: string) => ({
        key: "won",
        label: "Won",
        category,
        tone,
      });
      const def = (kind: string, o: ReturnType<typeof option>) => ({
        profiles: [
          {
            slug: kind,
            displayName: "Deal",
            properties: [
              { ...field("stage"), enumValues: ["won"], enumOptions: [o] },
            ],
          },
        ],
      });
      const stored = async (kind: string) =>
        (
          await q<{ o: unknown }>(
            `select constraints->'enumOptions'->0 as o from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = 'stage'`,
            [kind]
          )
        )[0]!.o;
      const changes = (kind: string, o: object) =>
        q(
          `update property_defs d set constraints = jsonb_set(constraints, '{enumOptions,0}', $2::jsonb) from profiles p
           where p.id = d.profile_id and p.slug = $1 and d.slug = 'stage'`,
          [kind, JSON.stringify(o)]
        );
      for (const known of [true, false]) {
        const kind = known ? "ab-known" : "ab-older";
        const id = await space();
        await pass(id, def(kind, option("done", "green")), {
          accepted: "install",
        });
        // The person's category; the colour is still the template's.
        await changes(kind, option("active", "green"));
        if (!known)
          await q(
            `update workspaces set settings = settings - 'templateGiven' where id = $1`,
            [id]
          );
        const V2 = def(kind, option("dropped", "blue"));
        const report = await pass(id, V2, { accepted: "update" });
        expect(await stored(kind), kind).toEqual(
          option("active", known ? "blue" : "green")
        );
        const lines = [
          'State "Won" (Deal), Category: "active" becomes "dropped"',
          ...(known
            ? []
            : ['State "Won" (Deal), Color: "green" becomes "blue"']),
        ];
        expect(
          Object.values(report.items.left)
            .map((l) => l.label)
            .sort(),
          kind
        ).toEqual(lines);
        // Theirs for sure waits for nobody; one nobody can tell is asked.
        expect(templateWaits(report).sort(), kind).toEqual(known ? [] : lines);
        await answerTemplateItems(h.db, {
          workspaceId: id,
          packageSlug: "tpl",
          left: report.items.left,
          ticked: (k) => k.startsWith("category:"),
        });
        await pass(id, V2, { accepted: "update" });
        expect(await stored(kind), kind).toEqual(
          option("dropped", known ? "blue" : "green")
        );
      }
    });

    it.each([
      ["the record says the template gave it", "removed"],
      ["a space older than the record", "unsure"],
      ["the same, after a start has written one", "unsure"],
      ["one of the first records", "unsure"],
      ["the same as one of the first records, after a start", "unsure"],
    ])(
      "a colour, a category or a person-only mark the person cleared stays cleared, and a tick brings it back: %s",
      async (when, why) => {
        const kind = `ab-cleared-${when.length}`;
        const id = await space();
        const option = (tone: string) => ({
          key: "won",
          label: "Won",
          category: "done",
          tone,
          humanOnly: true,
        });
        const def = (tone: string) => ({
          profiles: [
            {
              slug: kind,
              displayName: "Deal",
              properties: [
                {
                  ...field("stage"),
                  enumValues: ["won", "open"],
                  enumOptions: [
                    option(tone),
                    { key: "open", label: "Open", category: "open" },
                  ],
                },
              ],
            },
          ],
        });
        const stored = async () =>
          (
            await q<{ o: unknown }>(
              `select constraints->'enumOptions'->0 as o from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = 'stage'`,
              [kind]
            )
          )[0]!.o;
        await pass(id, def("green"), { accepted: "install" });
        const bare = { key: "won", label: "Won" };
        await q(
          `update property_defs d set constraints = jsonb_set(constraints, '{enumOptions,0}', $2::jsonb) from profiles p
         where p.id = d.profile_id and p.slug = $1 and d.slug = 'stage'`,
          [kind, JSON.stringify(bare)]
        );
        if (when.includes("first records")) await asFirstWritten(id);
        else if (why === "unsure")
          await q(
            `update workspaces set settings = settings - 'templateGiven' where id = $1`,
            [id]
          );
        if (when.startsWith("the same")) await pass(id, def("green"));
        const report = await pass(id, def("blue"), { accepted: "update" });
        expect(await stored()).toEqual(bare);
        expect(Object.values(report.items.left).map((l) => l.why)).toEqual([
          why,
          why,
          why,
        ]);
        expect(Object.values(report.items.left).map((l) => l.label)).toContain(
          'State "Won" (Deal), Color: "blue"'
        );
        // Theirs for sure: it waits for nobody. Else it is asked.
        expect(templateWaits(report)).toHaveLength(why === "removed" ? 0 : 3);
        await answerTemplateItems(h.db, {
          workspaceId: id,
          packageSlug: "tpl",
          left: report.items.left,
          ticked: (k) => k.startsWith("tone:"),
        });
        await pass(id, def("blue"), { accepted: "update" });
        expect(await stored()).toEqual({ ...bare, tone: "blue" });
      }
    );

    it("a colour the template starts to give a space it knows arrives, also after a start", async () => {
      const id = await space();
      const def = (tone?: string) => ({
        profiles: [
          {
            slug: "ab-new-tone",
            displayName: "Deal",
            properties: [
              {
                ...field("stage"),
                enumValues: ["won"],
                enumOptions: [
                  { key: "won", label: "Won", ...(tone ? { tone } : {}) },
                ],
              },
            ],
          },
        ],
      });
      await pass(id, def(), { accepted: "install" });
      await pass(id, def("blue"));
      const report = await pass(id, def("blue"), { accepted: "update" });
      expect(report.items.left).toEqual({});
      const [row] = await q<{ tone: string }>(
        `select constraints->'enumOptions'->0->>'tone' as tone from property_defs d join profiles p on p.id = d.profile_id where p.slug = 'ab-new-tone' and d.slug = 'stage'`
      );
      expect(row!.tone).toBe("blue");
    });

    it("the first status is not one the person removed, and the update still finishes", async () => {
      const id = await space();
      await pass(id, deal("zulu", V1), { accepted: "install" });
      await leaves("zulu", MINE);
      const report = await pass(id, deal("zulu", V1, "lost"), {
        accepted: "update",
      });
      expect(report.properties.lifecycles).toMatchObject({
        declared: [{ profile: "zulu", property: "stage" }],
        refused: [],
      });
      expect((await statesOf("zulu")).map(([k]) => k)).not.toContain("lost");
    });
  });

  it("a path whose field stays out is not declared, and the update finishes; a tick brings both", async () => {
    const id = await space();
    const withPath = {
      profiles: [
        {
          slug: "pathfinder",
          displayName: "Pathfinder",
          properties: [
            field("name"),
            {
              slug: "phase",
              label: "Phase",
              valueType: "string",
            },
            { ...field("code"), role: "reference" },
          ],
          lifecycle: {
            property: "phase",
            options: [
              { key: "todo", label: "To do", category: "open" },
              { key: "done", label: "Done", category: "done" },
            ],
            initialStatus: "todo",
          },
        },
      ],
    };
    await pass(id, withPath, { accepted: "install" });
    await dropField("pathfinder", "phase");
    await dropField("pathfinder", "code");
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );
    const phase = key.field("pathfinder", "phase");

    const dry = await reconcileWorkspaceFromDefinition({
      workspaceId: id,
      userId: USER,
      definition: withPath as never,
      installedByPackage: "tpl",
      accepted: "update",
      dryRun: true,
    });
    const unticked = await pass(id, withPath, { accepted: "update" });
    for (const report of [dry, unticked]) {
      expect(report.items.left[phase]?.why).toBe("unsure");
      expect(report.properties.lifecycles).toMatchObject({
        declared: [],
        refused: [],
      });
      expect(report.properties.roles?.refused ?? []).toEqual([]);
      expect(report.properties.roles?.declared ?? []).toEqual([]);
      expect(report.alsoChanged.join()).not.toMatch(/path|status/i);
    }

    await answerTemplateItems(h.db, {
      workspaceId: id,
      packageSlug: "tpl",
      left: unticked.items.left,
      ticked: (k) => k === phase,
    });
    const ticked = await pass(id, withPath, { accepted: "update" });
    expect(ticked.properties.lifecycles).toMatchObject({
      declared: [{ profile: "pathfinder", property: "phase" }],
      refused: [],
    });
  });

  it("a type that exists in another space is never shared here without its own yes", async () => {
    const other = await space();
    const id = await space();
    const reach = async () =>
      q(`select scope, workspace_id from profiles where slug = 'kilo'`).then(
        async (rows) => [
          rows,
          await q(`select 1 from space_access where workspace_id = $1`, [id]),
        ]
      );
    await pass(other, template("kilo"), { accepted: "install", by: "theirs" });
    await pass(id, template("lima"), { accepted: "install" });
    const both = {
      ...template("lima"),
      profiles: [...template("lima").profiles, ...template("kilo").profiles],
    };
    const before = await reach();
    await pass(id, both);
    const report = await pass(id, both, { accepted: "update" });
    expect(await reach()).toEqual(before);
    expect(report.items.left).toMatchObject({
      [key.kind("kilo")]: { why: "access" },
    });

    await answerTemplateItems(h.db, {
      workspaceId: id,
      packageSlug: "tpl",
      left: report.items.left,
      ticked: () => true,
    });
    const allowed = await pass(id, both, { accepted: "update" });
    expect(allowed.items.left).toEqual({});
    expect(await reach()).not.toEqual(before);
  });
});
