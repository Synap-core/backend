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

import { SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import * as schema from "../schema/index.js";
import { ProfileRepository } from "../repositories/profile-repository.js";
import { eventRepository } from "../repositories/event-repository.js";
import { PropertyDefRepository } from "../repositories/property-def-repository.js";
import { ViewRepository } from "../repositories/view-repository.js";
import { WorkspaceRepository } from "../repositories/workspace-repository.js";
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import { reconcileWorkspaceFromDefinition } from "./reconcile-workspace-from-definition.js";
import {
  answerTemplateItems,
  AUTOMATIONS_LISTED,
  AUTOMATIONS_TO_COME,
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

/** The Home and the menu, emptied as the app saves them. */
async function emptyHomeAndMenu(id: string): Promise<void> {
  const [home] = await q<{ id: string }>(
    `select id from views where workspace_id = $1 and metadata->>'homeScope' = 'workspace'`,
    [id]
  );
  await new ViewRepository(h.db as never, eventRepository).update(
    home!.id,
    { config: { layout: "bento", blocks: [] } } as never,
    USER
  );
  await new WorkspaceRepository(h.db as never, eventRepository).mergeSettings(
    id,
    { layout: { sidebarItems: [] } },
    USER
  );
}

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
        // A field's label, as the template gave it (born with it, recorded).
        [key.fieldLabel("alpha", "name")]: "name",
        [key.fieldLabel("alpha", "note")]: "note",
        [key.fieldLabel("alpha", "stage")]: "Stage",
        [key.state("alpha", "stage", "open")]: "Open",
        [key.view("alpha list")]: "",
        [key.home("clock:{}")]: "",
        [key.menu("profile:alpha")]: "",
        [AUTOMATIONS_LISTED]: AUTOMATIONS_TO_COME,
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
        given: {
          [key.view("All software")]: "",
          [AUTOMATIONS_LISTED]: AUTOMATIONS_TO_COME,
        },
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
    await emptyHomeAndMenu(id);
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

  describe("an item that cannot be written", () => {
    const refuse = (table: string, where: string, code: string) =>
      h.client!.exec(
        `create or replace function refuse() returns trigger language plpgsql as $$ begin raise exception 'refused' using errcode = '${code}'; end $$;
         create trigger refuse before insert on ${table} for each row when (${where}) execute function refuse()`
      );
    const allow = (table: string) =>
      h.client!.exec(`drop trigger refuse on ${table}`);
    const V2 = (kind: string) => ({
      ...template(kind, { fields: ["budget", "note"] }),
      views: [
        ...template(kind).views,
        { name: `${kind} new`, type: "table", scopeProfileSlug: kind },
        { name: `${kind} last`, type: "table", scopeProfileSlug: kind },
      ],
    });
    const boards = async (id: string) =>
      (
        await q<{ name: string }>(
          `select name from views where workspace_id = $1 and type = 'table' order by name`,
          [id]
        )
      ).map((v) => v.name);

    it.each([
      ["views", "new.name like '%new'", "View"],
      ["property_defs", "new.slug = 'budget'", "Field"],
    ])(
      "a name already taken (%s): named and passed over, the rest arrives, and the next update brings it",
      async (table, where, what) => {
        const kind = `taken-${table === "views" ? "board" : "field"}`;
        const id = await space();
        await pass(id, template(kind), { accepted: "install" });
        await refuse(table, where, "23505");
        const report = await pass(id, V2(kind), { accepted: "update" });
        await allow(table);
        expect(report.passedOver).toEqual([
          expect.stringMatching(
            new RegExp(`^${what} .*: something here already has this name$`)
          ),
        ]);
        expect(await boards(id)).toContain(`${kind} last`);
        expect(await fields(kind)).toContain("note");

        await pass(id, V2(kind), { accepted: "update" });
        expect(await boards(id)).toContain(`${kind} new`);
        expect(await fields(kind)).toContain("budget");
      }
    );

    it("any other error stops the pass, and a second yes finishes", async () => {
      const id = await space();
      await pass(id, template("broken"), { accepted: "install" });
      await refuse("views", "new.name like '%new'", "XX000");
      await expect(
        pass(id, V2("broken"), { accepted: "update" })
      ).rejects.toThrow();
      await allow("views");
      await pass(id, V2("broken"), { accepted: "update" });
      expect(await boards(id)).toEqual([
        "broken last",
        "broken list",
        "broken new",
      ]);
    });

    it("at a start it waits, so the update stays offered", async () => {
      const id = await space();
      await pass(id, template("at-start"), { accepted: "install" });
      await refuse("property_defs", "new.slug = 'budget'", "23505");
      const start = await pass(id, V2("at-start"));
      await allow("property_defs");
      expect(templateWaits(start)).toContain('Field "budget" (at-start)');
      expect(await fields("at-start")).toContain("note");
    });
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

  it("a board not added names the types that are missing, and none when the person deleted it", async () => {
    const id = await space();
    const kinds = ["board-one", "board-two"];
    const def = (...views: string[]) => ({
      profiles: kinds.map((slug) => ({
        slug,
        displayName: slug,
        properties: [field("name")],
      })),
      views: views.map((name) => ({
        name,
        type: "table",
        scopeProfileSlugs: kinds,
      })),
    });
    await pass(id, def("Mine to keep", "Deleted map"), { accepted: "install" });
    await q(
      `delete from views where workspace_id = $1 and name = 'Deleted map'`,
      [id]
    );
    const [row] = await q<{ id: string }>(
      `select id from profiles where slug = 'board-two'`
    );
    await new ProfileRepository(h.db as never).delete(row!.id);

    const report = await pass(id, def("Mine to keep", "Deleted map", "New"), {
      accepted: "update",
    });
    expect(report.notAdded).toEqual([
      'View "New": it shows "board-two", which this space does not use',
    ]);
    expect(report.items.left[key.view("Deleted map")]).toMatchObject({
      why: "removed",
      label: 'View "Deleted map"',
    });
    expect(report.views.skipped).toEqual(["Mine to keep"]);
  });

  it("a question says when its yes reaches other spaces, and what is not known to stay here says so", async () => {
    const id = await space();
    const SCOPES = {
      own: { scope: "workspace", entityScope: "workspace" },
      shared: { scope: "shared" },
      unsaid: {},
    };
    const type = (
      slug: string,
      scope: keyof typeof SCOPES,
      more: string[] = []
    ) => ({
      slug,
      displayName: slug,
      description: "Words",
      ...SCOPES[scope],
      properties: [field("name"), ...more.map(field)],
    });
    const V1 = {
      profiles: [
        type("reach-own", "own"),
        type("reach-shared", "shared"),
        type("reach-unsaid", "unsaid"),
      ],
    };
    await pass(id, V1, { accepted: "install" });
    await q(
      `update profiles set ui_hints = ui_hints - 'description' where slug like 'reach-%'`
    );
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );
    const V2 = {
      profiles: [
        type("reach-own", "own", ["extra"]),
        type("reach-shared", "shared", ["extra"]),
        type("reach-unsaid", "unsaid", ["extra"]),
        type("reach-new-own", "own"),
        type("reach-new-shared", "unsaid"),
      ],
      views: [{ name: "New", type: "whiteboard" }],
    };
    const { items } = await pass(id, V2, { accepted: "update" });
    const reaches = Object.fromEntries(
      Object.entries(items.left).map(([k, l]) => [k, l.shared === true])
    );
    expect(reaches).toEqual({
      [key.view("New")]: false,
      [key.kind("reach-new-own")]: false,
      [key.about("reach-own")]: false,
      [key.field("reach-own", "extra")]: false,
      [key.kind("reach-new-shared")]: true,
      [key.about("reach-shared")]: true,
      [key.field("reach-shared", "extra")]: true,
      [key.about("reach-unsaid")]: true,
      // The type was never shared: its new field is a copy for this space.
      [key.field("reach-unsaid", "extra")]: false,
    });
    // And it is what a yes then does: one said to reach others is on the type
    // itself, any other is read by this space alone.
    await answerTemplateItems(h.db, {
      workspaceId: id,
      packageSlug: "tpl",
      left: items.left,
      ticked: () => true,
    });
    await pass(id, V2, { accepted: "update" });
    const written = await q<{ kind: string; space: string | null }>(
      `select p.slug as kind, d.workspace_id as space from property_defs d
         join profiles p on p.id = d.profile_id
        where d.slug = 'extra' and p.slug like 'reach-%' order by p.slug`
    );
    expect(written).toEqual([
      { kind: "reach-own", space: id },
      { kind: "reach-shared", space: null },
      { kind: "reach-unsaid", space: id },
    ]);
  });

  it("what a pass never reached stays unknown by name: it is asked once its type is back", async () => {
    const id = await space();
    const [one, two] = ["reach-one", "reach-two"];
    const def = {
      profiles: [one, two].map((slug) => ({
        slug,
        displayName: slug,
        description: "Words",
        properties: [{ ...field("size"), enumValues: ["s"] }, field("name")],
      })),
      views: [
        { name: "Two's board", type: "table", scopeProfileSlug: two },
        { name: "One's board", type: "table", scopeProfileSlug: one },
      ],
      relationDefs: [{ slug: "reach_of", displayName: "Of" }],
      entityLinks: [
        { sourceProfileSlug: one, targetProfileSlug: two, type: "reach_of" },
      ],
      layoutConfig: { sidebarItems: [{ kind: "profile", profileSlug: two }] },
    };
    await pass(id, def, { accepted: "install" });
    await q(
      `delete from views where workspace_id = $1 and name = 'Two''s board'`,
      [id]
    );
    const [row] = await q<{ id: string }>(
      `select id from profiles where slug = $1`,
      [two]
    );
    await new ProfileRepository(h.db as never).delete(row!.id);
    await q(
      `update workspaces set settings = settings - 'templateGiven' where id = $1`,
      [id]
    );

    const report = await pass(id, def, { accepted: "update" });
    // Its type is what stands in the way: no question about it now.
    const waiting = [
      key.view("Two's board"),
      key.link(`${one}->${two}:reach_of`),
      key.menu(`profile:${two}`),
      key.field(two!, "size"),
      key.state(two!, "size", "s"),
      key.about(two!),
    ];
    for (const one of waiting)
      expect(report.items.left, one).not.toHaveProperty([one]);
    const { unsure } = await recordOf(id);
    expect(unsure).toEqual(expect.arrayContaining(waiting));
    // What the pass did weigh is not among them.
    expect(unsure).not.toContain(key.view("One's board"));

    // The app's own way to bring a deleted type back.
    await new ProfileRepository(h.db as never).reactivate(row!.id);
    const back = await pass(id, def, { accepted: "update" });
    expect(back.views.added).toEqual([]);
    expect(back.items.left[key.view("Two's board")]?.why).toBe("unsure");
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
      expect(report.items.left).toMatchObject({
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

  describe("a value the person cleared", () => {
    /** 0: the template says nothing yet. */
    const def = (kind: string, v: 0 | 1 | 2) => {
      const of = <T>(one: T, two: T) => (v === 1 ? one : two);
      const pick = (key: string) =>
        v === 0 ? {} : { constraints: { defaultValue: key } };
      return {
        profiles: [
          {
            slug: kind,
            displayName: "Story",
            scope: "shared",
            semanticSlug: "story",
            icon: "book",
            color: "#123456",
            ...(v === 0
              ? {}
              : {
                  description: of("Old words", "New words"),
                  uiHints: {
                    presentation: { density: of("compact", "full") },
                  },
                }),
            properties: [
              {
                ...field("code"),
                inputType: "text",
                placeholder: "ABC-1",
                ...(v === 0 ? {} : { role: of("reference", "identifier") }),
              },
              {
                ...field("size"),
                enumValues: ["s", "l"],
                ...pick(of("s", "l")),
              },
              { ...field("status"), enumValues: ["draft", "active"] },
              {
                ...field("other"),
                valueType: "entity_id",
                ...(v === 0
                  ? {}
                  : {
                      targetProfileSlug: `${kind}-${of("a", "b")}`,
                      relation: `${kind}_${of("r1", "r2")}`,
                    }),
              },
              {
                // A field of several kinds: its other kinds are a value too.
                ...field("both"),
                valueType: "entity_id",
                ...(v === 0
                  ? {}
                  : {
                      targetProfileSlug: `${kind}-a`,
                      targetProfileSlugs: [`${kind}-a`, `${kind}-b`],
                    }),
              },
            ],
            ...(v === 0
              ? {}
              : {
                  lifecycle: {
                    property: "status",
                    initialStatus: of("active", "draft"),
                    options: [
                      { key: "draft", category: "open" },
                      { key: "active", category: "active" },
                    ],
                  },
                }),
          },
          ...["a", "b"].map((one) => ({
            slug: `${kind}-${one}`,
            displayName: one,
            properties: [],
          })),
          {
            slug: `${kind}-role`,
            displayName: "Role",
            profileKind: "role",
            applicableKinds: [kind],
            roleCategory: "provider",
            properties: [],
          },
        ],
        entityLinks: ["r1", "r2"].map((type) => ({
          sourceProfileSlug: kind,
          targetProfileSlug: `${kind}-a`,
          type: `${kind}_${type}`,
          label: type,
          ...(v > 0 && type === "r1" ? { required: true } : {}),
        })),
      };
    };
    const link = (slug: string, column: string) => ({
      clear: `update profile_properties l set ${column} = null from property_defs d join profiles p on p.id = d.profile_id
              where l.property_def_id = d.id and p.slug = $1 and d.slug = '${slug}'`,
      read: `select l.${column}::text as v from profile_properties l join property_defs d on d.id = l.property_def_id
             join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = '${slug}'`,
    });
    const points = (column: string, table: string, chars: number) => ({
      clear: `update property_defs d set ${column} = null from profiles p
              where p.id = d.profile_id and p.slug = $1 and d.slug = 'other'`,
      read: `select right(t.slug, ${chars}) as v from property_defs d join profiles p on p.id = d.profile_id
             left join ${table} t on t.id = d.${column} where p.slug = $1 and d.slug = 'other'`,
    });
    const isPath = link("status", "is_lifecycle");
    /**
     * Every value an update fills in when the space has none. `same`: both
     * versions say it alike, so a proven clearing is no question at all.
     */
    const VALUES: Record<
      string,
      {
        key: (kind: string) => string;
        clear: string;
        read: string;
        next: string;
        same?: true;
      }
    > = {
      "the type a field points to": {
        key: (kind) => key.points(kind, "other"),
        ...points("target_profile_id", "profiles", 1),
        next: "b",
      },
      "the other types a field points to": {
        key: (kind) => key.alsoPoints(kind, "both"),
        clear: `update property_defs d set target_profile_ids = null from profiles p
                where p.id = d.profile_id and p.slug = $1 and d.slug = 'both'`,
        read: `select right(t.slug, 1) as v from property_defs d join profiles p on p.id = d.profile_id
               left join profiles t on t.id = d.target_profile_ids[2] where p.slug = $1 and d.slug = 'both'`,
        next: "b",
        same: true,
      },
      "the kind of link a field writes": {
        key: (kind) => key.links(kind, "other"),
        ...points("relation_def_id", "relation_defs", 2),
        next: "r2",
      },
      "a link's required mark": {
        key: (kind) => key.required(`${kind}->${kind}-a:${kind}_r1`),
        clear: `update profile_relations r set metadata = r.metadata - 'required' - 'requiredBy' from profiles p, relation_defs d
                where p.id = r.source_profile_id and d.id = r.relation_def_id and p.slug = $1 and d.slug like '%_r1'`,
        read: `select r.metadata->>'required' as v from profile_relations r join profiles p on p.id = r.source_profile_id
               join relation_defs d on d.id = r.relation_def_id where p.slug = $1 and d.slug like '%_r1'`,
        next: "true",
        same: true,
      },
      "a type's path": {
        key: (kind) => key.path(kind),
        clear: isPath.clear.replace("= null", "= false"),
        read: isPath.read.replace(
          "l.is_lifecycle::text",
          "case when l.is_lifecycle then 'true' end"
        ),
        next: "true",
        same: true,
      },
      "a type's description": {
        key: (kind: string) => key.about(kind),
        clear: `update profiles set ui_hints = ui_hints - 'description' where slug = $1`,
        read: `select ui_hints->>'description' as v from profiles where slug = $1`,
        next: "New words",
      },
      "a type's look": {
        key: (kind: string) => key.look(kind),
        clear: `update profiles set ui_hints = ui_hints - 'presentation' where slug = $1`,
        read: `select ui_hints->'presentation'->>'density' as v from profiles where slug = $1`,
        next: "full",
      },
      "a field's starting value": {
        key: (kind: string) => key.starts(kind, "size"),
        clear: `update property_defs d set constraints = d.constraints - 'defaultValue' from profiles p
                where p.id = d.profile_id and p.slug = $1 and d.slug = 'size'`,
        read: `select d.constraints->>'defaultValue' as v from property_defs d join profiles p on p.id = d.profile_id
               where p.slug = $1 and d.slug = 'size'`,
        next: "l",
      },
      "a path's first status": {
        key: (kind: string) => key.starts(kind, "status"),
        ...link("status", "default_value"),
        next: '"draft"',
      },
      "a field's role": {
        key: (kind: string) => key.role(kind, "code"),
        ...link("code", "semantic_role"),
        next: "identifier",
      },
    };
    const names = Object.keys(VALUES);
    let k = 0;

    it.each(
      names.flatMap((what) =>
        (
          [
            "proven",
            "no record",
            "no record, then a start",
            "one of the first records",
            "one of the first records, then a start",
          ] as const
        ).map((when) => [what, when] as const)
      )
    )("%s stays cleared, and is asked about (%s)", async (what, when) => {
      const { clear, read, next, same, key: keyOf } = VALUES[what]!;
      const kind = `cleared-${++k}`;
      const value = async () => (await q<{ v: string }>(read, [kind]))[0]!.v;
      const id = await space();
      await pass(id, def(kind, 1), { accepted: "install" });
      expect(await value()).toBeTruthy();
      await q(clear, [kind]);
      if (when.startsWith("one of")) await asFirstWritten(id);
      else if (when !== "proven")
        await q(
          `update workspaces set settings = settings - 'templateGiven' where id = $1`,
          [id]
        );
      if (when.endsWith("then a start")) await pass(id, def(kind, 1));

      const report = await pass(id, def(kind, 2), { accepted: "update" });
      expect(await value()).toBeNull();
      if (same && when === "proven") {
        expect(report.items.left).toEqual({});
        // Nor does a path taken away move where its field starts.
        if (what === "a type's path")
          expect(
            report.alsoChanged.filter((line) => line.includes('"status"'))
          ).toEqual([]);
        return;
      }
      expect(report.items.left[keyOf(kind)]?.why).toBe(
        when === "proven" ? "removed" : "unsure"
      );
      // Said once, as a question: never also as something the yes changes.
      const { label } = report.items.left[keyOf(kind)]!;
      expect(report.alsoChanged).not.toContain(label);

      await answerTemplateItems(h.db, {
        workspaceId: id,
        packageSlug: "tpl",
        left: report.items.left,
        ticked: (one) => one === keyOf(kind),
      });
      await pass(id, def(kind, 2), { accepted: "update" });
      expect(await value()).toBe(next);
    });

    /**
     * Not a list of ours: every column of the four tables, and every key of
     * their bags, as the schema and an install give them.
     */
    describe("every stored value of a type, a field and a link", () => {
      const TABLES = {
        // The type, and a role the same template makes.
        profiles: "slug in ($1, $1 || '-role')",
        property_defs: "profile_id = (select id from profiles where slug = $1)",
        profile_properties:
          "profile_id = (select id from profiles where slug = $1)",
        profile_relations:
          "source_profile_id = (select id from profiles where slug = $1)",
      };
      type Table = keyof typeof TABLES;
      const TABLE_OF = {
        profiles: schema.profiles,
        property_defs: schema.propertyDefs,
        profile_properties: schema.profileProperties,
        profile_relations: schema.profileRelations,
      };
      interface Slot {
        table: Table;
        column: string;
        /** A key of a jsonb bag. */
        bag?: string;
        empty: string;
      }
      const nameOf = (s: Slot) =>
        `${s.table}.${s.column}${s.bag ? `.${s.bag}` : ""}`;
      /** Rows are read by what they are, never by an id of their own. */
      const read = async (s: Slot, kind: string) =>
        JSON.stringify(
          (
            await q<{ v: unknown }>(
              `select to_jsonb(${s.bag ? `t.${s.column}->'${s.bag}'` : `t.${s.column}`}) as v from ${s.table} t
               where ${TABLES[s.table]} order by t.ctid`,
              [kind]
            )
          )
            .map((r) => JSON.stringify(r.v ?? null))
            .sort()
        );
      const slotsOf = async (kind: string): Promise<Slot[]> => {
        const slots: Slot[] = [];
        for (const table of Object.keys(TABLES) as Table[]) {
          for (const c of getTableConfig(TABLE_OF[table]).columns) {
            // It must say something, or the database itself fills it in.
            if (c.notNull && (!c.hasDefault || c.default instanceof SQL))
              continue;
            const bags =
              c.dataType === "json"
                ? await q<{ k: string }>(
                    `select distinct jsonb_object_keys(${c.name}) as k from ${table}
                     where ${TABLES[table]} and jsonb_typeof(${c.name}) = 'object'`,
                    [kind]
                  )
                : [];
            for (const { k: bag } of bags)
              slots.push({
                table,
                column: c.name,
                bag,
                empty: `${c.name} - '${bag}'`,
              });
            if (bags.length === 0)
              slots.push({
                table,
                column: c.name,
                empty: !c.notNull
                  ? "null"
                  : `'${typeof c.default === "object" ? JSON.stringify(c.default) : String(c.default)}'`,
              });
          }
        }
        return slots;
      };
      const wipe = (s: Slot, kind: string) =>
        q(
          `update ${s.table} set ${s.column} = ${s.empty} where ${TABLES[s.table]}`,
          [kind]
        );

      /** Written again on purpose, each with its reason. */
      const REFILLED: Record<string, string> = {
        "profiles.ui_hints.nameFromCatalog":
          "the pod's own mark: the name the template gave, never shown",
      };
      /** No template writes them: nothing to fill in again. */
      const NOT_THE_TEMPLATES: Record<string, string> = {
        "profile_properties.required": "a person's rule on their field",
        "profile_properties.temporal_role": "no word in a template",
        "profile_relations.display_order": "no word in a template",
        "profile_relations.property_def_id": "no word in a template",
        "profiles.ai_posture": "a person's choice",
        "profiles.default_dashboard_renderer": "a person's choice",
        "profiles.default_detail_renderer": "a person's choice",
        "profiles.default_list_renderer": "a person's choice",
        "profiles.default_renderers": "a person's choice",
        "profiles.default_values": "no word in a template",
        "profiles.is_active": "off only when the type is deleted",
        "profiles.lifecycle": "the row's own state, not what it says",
        "profiles.parent_profile_id": "no word in a template",
        "profiles.plural": "a person's word",
        "profiles.synonyms": "a person's words",
        "profiles.version": "counted by the pod",
        "property_defs.workspace_id": "set only on a type another space made",
      };

      it("is there after an install, or named as not the template's", async () => {
        const id = await space();
        await pass(id, def("slots-all", 1), { accepted: "install" });
        const empty: string[] = [];
        for (const slot of await slotsOf("slots-all")) {
          const said = await read(slot, "slots-all");
          await q("begin");
          await wipe(slot, "slots-all");
          if ((await read(slot, "slots-all")) === said)
            empty.push(nameOf(slot));
          await q("rollback");
        }
        expect(empty.sort()).toEqual(Object.keys(NOT_THE_TEMPLATES).sort());
      });

      it("stays cleared through an accepted update, or is named with its reason", async () => {
        const first = await space();
        await pass(first, def("slot", 1), { accepted: "install" });
        const refilled: string[] = [];
        for (const [i, slot] of (await slotsOf("slot")).entries()) {
          const name = nameOf(slot);
          if (name in NOT_THE_TEMPLATES) continue;
          const kind = `slot-${i}`;
          const id = await space();
          await pass(id, def(kind, 1), { accepted: "install" });
          await wipe(slot, kind);
          const cleared = await read(slot, kind);
          try {
            await pass(id, def(kind, 2), { accepted: "update" });
          } catch (err) {
            refilled.push(`${name}: ${String(err).slice(0, 80)}`);
            continue;
          }
          if ((await read(slot, kind)) !== cleared) refilled.push(name);
        }
        expect(refilled.sort()).toEqual(Object.keys(REFILLED).sort());
      }, 300_000);
    });

    it.each(["one of the first records", "no record"])(
      "a yes given on the page, before any update ran, brings it at once: %s",
      async (when) => {
        const {
          clear,
          read,
          next,
          key: keyOf,
        } = VALUES["a type's description"]!;
        const kind = `cleared-page-${when.length}`;
        const id = await space();
        await pass(id, def(kind, 1), { accepted: "install" });
        if (when === "no record")
          await q(
            `update workspaces set settings = settings - 'templateGiven' where id = $1`,
            [id]
          );
        else await asFirstWritten(id);
        await q(clear, [kind]);
        // The page reads, the person answers, then the update runs.
        const page = await reconcileWorkspaceFromDefinition({
          workspaceId: id,
          userId: USER,
          definition: def(kind, 2) as never,
          installedByPackage: "tpl",
          accepted: "update",
          dryRun: true,
        });
        expect(page.items.left[keyOf(kind)]?.why).toBe("unsure");
        await answerTemplateItems(h.db, {
          workspaceId: id,
          packageSlug: "tpl",
          left: page.items.left,
          ticked: (one) => one === keyOf(kind),
        });
        const report = await pass(id, def(kind, 2), { accepted: "update" });
        expect((await q<{ v: string }>(read, [kind]))[0]!.v).toBe(next);
        expect(report.items.left).not.toHaveProperty([keyOf(kind)]);
      }
    );

    it("a cleared list of choices stays absent, never an empty one", async () => {
      const kind = "cleared-choices";
      const id = await space();
      await pass(id, def(kind, 1), { accepted: "install" });
      const read = async () =>
        q(
          `select d.constraints ? 'enum' as has from property_defs d join profiles p on p.id = d.profile_id
           where p.slug = $1 and d.slug = 'size'`,
          [kind]
        );
      expect(await read()).toEqual([{ has: true }]);
      await q(
        `update property_defs d set constraints = d.constraints - 'enum' from profiles p
         where p.id = d.profile_id and p.slug = $1 and d.slug = 'size'`,
        [kind]
      );
      const report = await pass(id, def(kind, 2), { accepted: "update" });
      expect(await read()).toEqual([{ has: false }]);
      expect(report.properties.enumsUpdated).toEqual([]);
    });

    it("labelled choices a person opened to any value stay open, and still follow the template's labels", async () => {
      const kind = "opened-choices";
      const of = (label: string) => ({
        profiles: [
          {
            slug: kind,
            displayName: "Story",
            properties: [
              {
                ...field("size"),
                enumValues: ["s"],
                enumOptions: [{ key: "s", label }],
              },
            ],
          },
        ],
      });
      const id = await space();
      await pass(id, of("Small"), { accepted: "install" });
      // The field's own form saves its rules whole: the list left out.
      const [row] = await q<{ id: string; constraints: object }>(
        `select d.id, d.constraints from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = 'size'`,
        [kind]
      );
      const { enum: _list, ...open } = row!.constraints as { enum: unknown };
      await new PropertyDefRepository(h.db as never).update(row!.id, {
        constraints: open,
      });
      const now = async () =>
        (
          await q<{ constraints: object }>(
            `select constraints from property_defs where id = $1`,
            [row!.id]
          )
        )[0]!.constraints;
      const same = await pass(id, of("Small"), { accepted: "update" });
      expect(await now()).toEqual(open);
      expect(same.properties.enumsUpdated).toEqual([]);
      await pass(id, of("Little"), { accepted: "update" });
      expect(await now()).toEqual({
        enumOptions: [{ key: "s", label: "Little" }],
      });
    });

    it("the kind of link a person chose stays, and is asked about", async () => {
      const kind = "chosen-link";
      const { read } = VALUES["the kind of link a field writes"]!;
      const id = await space();
      await pass(
        id,
        {
          ...def(kind, 1),
          relationDefs: [{ slug: `${kind}_r3`, displayName: "Mine" }],
        },
        { accepted: "install" }
      );
      await q(
        `update property_defs d set relation_def_id = (select id from relation_defs where slug = $2) from profiles p
         where p.id = d.profile_id and p.slug = $1 and d.slug = 'other'`,
        [kind, `${kind}_r3`]
      );
      const report = await pass(id, def(kind, 2), { accepted: "update" });
      expect((await q<{ v: string }>(read, [kind]))[0]!.v).toBe("r3");
      expect(report.items.left[key.links(kind, "other")]).toMatchObject({
        why: "edited",
        now: `${kind}_r3`,
      });
    });

    it("a required mark a person set stays when the template says it is not", async () => {
      const kind = "mine-required";
      const { read } = VALUES["a link's required mark"]!;
      const says = (required: boolean) => ({
        ...def(kind, 0),
        entityLinks: def(kind, 0).entityLinks.map((l) => ({ ...l, required })),
      });
      const id = await space();
      await pass(id, says(false), { accepted: "install" });
      await q(
        `update profile_relations set metadata = '{"required": true}' where source_profile_id = (select id from profiles where slug = $1)`,
        [kind]
      );
      await pass(id, says(false), { accepted: "update" });
      expect((await q<{ v: string }>(read, [kind]))[0]!.v).toBe("true");
    });

    describe("the first status of a path", () => {
      /** v1 starts at "active", v2 at "draft"; the field keeps its own copy. */
      const story = (kind: string, v: 1 | 2, path: boolean) => ({
        profiles: [
          {
            slug: kind,
            displayName: "Story",
            properties: [
              field("name"),
              {
                ...field("status"),
                enumValues: ["draft", "active"],
                constraints: { defaultValue: v === 1 ? "active" : "draft" },
              },
            ],
            ...(path
              ? {
                  lifecycle: {
                    property: "status",
                    initialStatus: v === 1 ? "active" : "draft",
                    options: [
                      { key: "draft", category: "open" },
                      { key: "active", category: "active" },
                    ],
                  },
                }
              : {}),
          },
        ],
      });
      const first = async (kind: string) =>
        (
          await q<{ v: string | null; path: boolean }>(
            `select l.default_value #>> '{}' as v, l.is_lifecycle as path from profile_properties l
             join property_defs d on d.id = l.property_def_id join profiles p on p.id = d.profile_id
             where p.slug = $1 and d.slug = 'status'`,
            [kind]
          )
        )[0];
      const forget = (id: string) =>
        q(
          `update workspaces set settings = settings - 'templateGiven' where id = $1`,
          [id]
        );
      const tick = async (id: string, kind: string, report: unknown) => {
        await answerTemplateItems(h.db, {
          workspaceId: id,
          packageSlug: "tpl",
          left: (report as { items: { left: never } }).items.left,
          ticked: (one) => one === key.starts(kind, "status"),
        });
        await pass(id, story(kind, 2, true), { accepted: "update" });
      };

      it.each([true, false])(
        "is the link's own, whatever copy the field keeps (on record: %s)",
        async (known) => {
          const kind = `first-copy-${known ? "known" : "old"}`;
          const id = await space();
          await pass(id, story(kind, 1, true), { accepted: "install" });
          await q(
            `update profile_properties l set default_value = null from property_defs d join profiles p on p.id = d.profile_id
             where l.property_def_id = d.id and p.slug = $1 and d.slug = 'status'`,
            [kind]
          );
          if (!known) await forget(id);
          await pass(id, story(kind, 1, true));
          const report = await pass(id, story(kind, 2, true), {
            accepted: "update",
          });
          expect(await first(kind)).toEqual({ v: null, path: true });
          expect(report.items.left[key.starts(kind, "status")]?.why).toBe(
            known ? "removed" : "unsure"
          );
          await tick(id, kind, report);
          expect(await first(kind)).toEqual({ v: "draft", path: true });
        }
      );

      it.each([true, false])(
        "stays cleared when its field becomes the path (on record: %s)",
        async (known) => {
          const kind = `first-becomes-${known ? "known" : "old"}`;
          const id = await space();
          await pass(id, story(kind, 1, false), { accepted: "install" });
          await q(
            `update property_defs d set constraints = d.constraints - 'defaultValue' from profiles p
             where p.id = d.profile_id and p.slug = $1 and d.slug = 'status'`,
            [kind]
          );
          if (!known) await forget(id);
          await pass(id, story(kind, 1, false));
          const report = await pass(id, story(kind, 2, true), {
            accepted: "update",
          });
          expect(await first(kind)).toEqual({ v: null, path: true });
          expect(report.items.left[key.starts(kind, "status")]?.why).toBe(
            known ? "removed" : "unsure"
          );
          await tick(id, kind, report);
          expect(await first(kind)).toEqual({ v: "draft", path: true });
        }
      );

      it.each([
        ["done", "of its own", { v: "mine", path: true }],
        [undefined, "with no category", { v: null, path: false }],
      ] as const)(
        "a field that starts on a state of the person's (%s) keeps that start when it becomes the path",
        async (category, what, expected) => {
          const kind = `first-own-${category ?? "plain"}`;
          const id = await space();
          await pass(id, story(kind, 1, false), { accepted: "install" });
          await q(
            `update property_defs d set constraints = d.constraints || $2::jsonb from profiles p
             where p.id = d.profile_id and p.slug = $1 and d.slug = 'status'`,
            [
              kind,
              JSON.stringify({
                enum: ["draft", "active", "mine"],
                enumOptions: [
                  { key: "draft" },
                  { key: "active" },
                  { key: "mine", label: "Mine", ...(category && { category }) },
                ],
                defaultValue: "mine",
              }),
            ]
          );
          const report = await pass(id, story(kind, 2, true), {
            accepted: "update",
          });
          expect(await first(kind), what).toEqual(expected);
          expect(report.properties.lifecycles?.refused).toEqual([]);
          // Never silent: what stands in the way is named.
          expect(report.notAdded).toEqual(
            category
              ? []
              : [
                  'The path of "Story": new ones start as "Mine", which has no category yet',
                ]
          );
        }
      );

      it("a type another template made keeps its field's start as it becomes the path, and it is asked", async () => {
        const kind = "first-theirs";
        const id = await space();
        await pass(id, story(kind, 1, false), {
          accepted: "install",
          by: "another",
        });
        await pass(id, story(kind, 1, false), { accepted: "install" });
        const report = await pass(id, story(kind, 2, true), {
          accepted: "update",
        });
        expect(await first(kind)).toEqual({ v: "active", path: true });
        expect(report.items.left[key.starts(kind, "status")]).toMatchObject({
          why: "maybe-edited",
          now: "active",
        });
        await tick(id, kind, report);
        expect(await first(kind)).toEqual({ v: "draft", path: true });
      });

      it("arrives with the path when the template never said one before", async () => {
        const kind = "first-new";
        const id = await space();
        const bare = story(kind, 1, false);
        delete (bare.profiles[0]!.properties[1] as { constraints?: unknown })
          .constraints;
        await pass(id, bare, { accepted: "install" });
        const report = await pass(id, story(kind, 2, true), {
          accepted: "update",
        });
        expect(await first(kind)).toEqual({ v: "draft", path: true });
        expect(report.items.left).toEqual({});
      });

      it.each([true, false])(
        "a path that names none asks nothing, whatever start its field declares (on record: %s)",
        async (known) => {
          const kind = `first-unsaid-${known ? "known" : "old"}`;
          const unsaid = (v: 1 | 2) => {
            const def = story(kind, v, true);
            delete (
              def.profiles[0]! as { lifecycle?: { initialStatus?: string } }
            ).lifecycle!.initialStatus;
            return def;
          };
          const id = await space();
          await pass(id, unsaid(1), { accepted: "install" });
          expect(await first(kind)).toEqual({ v: null, path: true });
          if (!known) await forget(id);
          await pass(id, unsaid(1));
          const report = await pass(id, unsaid(2), { accepted: "update" });
          expect(report.items.left).toEqual({});
          expect(await first(kind)).toEqual({ v: null, path: true });
        }
      );

      it("a field keeps its start as it becomes a path that names none", async () => {
        const kind = "first-goes-along";
        const id = await space();
        await pass(id, story(kind, 1, false), { accepted: "install" });
        const def = story(kind, 1, true);
        delete (def.profiles[0]! as { lifecycle?: { initialStatus?: string } })
          .lifecycle!.initialStatus;
        await pass(id, def, { accepted: "update" });
        expect(await first(kind)).toEqual({ v: "active", path: true });
      });

      it("a path is not offered while its field is off the type, and the update finishes", async () => {
        const kind = "first-field-off";
        const id = await space();
        await pass(id, story(kind, 1, true), { accepted: "install" });
        await q(
          `delete from profile_properties l using property_defs d, profiles p
           where l.property_def_id = d.id and p.id = d.profile_id and p.slug = $1 and d.slug = 'status'`,
          [kind]
        );
        await forget(id);
        const report = await pass(id, story(kind, 2, true), {
          accepted: "update",
        });
        expect(report.items.left).not.toHaveProperty([key.path(kind)]);
        expect(report.properties.lifecycles).toMatchObject({
          declared: [],
          refused: [],
        });
      });
    });

    it("a first status cleared on a type another template made stays cleared too", async () => {
      const { clear, read } = VALUES["a path's first status"]!;
      const kind = "cleared-theirs";
      const id = await space();
      await pass(id, def(kind, 1), { accepted: "install" });
      await q(
        `update profiles set ui_hints = ui_hints || '{"nameFromPackage":"another"}'::jsonb where slug = $1`,
        [kind]
      );
      await q(clear, [kind]);
      const report = await pass(id, def(kind, 2), { accepted: "update" });
      expect((await q<{ v: string }>(read, [kind]))[0]!.v).toBeNull();
      expect(report.items.left[key.starts(kind, "status")]?.why).toBe(
        "removed"
      );
    });

    it("one the template starts to say arrives with no question, also after a start", async () => {
      const id = await space();
      await pass(id, def("cleared-none", 0), { accepted: "install" });
      await pass(id, def("cleared-none", 2));
      const report = await pass(id, def("cleared-none", 2), {
        accepted: "update",
      });
      expect(report.items.left).toEqual({});
      for (const what of names)
        expect(
          (await q<{ v: string }>(VALUES[what]!.read, ["cleared-none"]))[0]!.v,
          what
        ).toBe(VALUES[what]!.next);
    });
  });

  describe("what the space and the template both say", () => {
    const def = (
      kind: string,
      v: 1 | 2,
      extra: { scope?: string; path?: boolean } = {}
    ) => ({
      profiles: [
        {
          slug: kind,
          displayName: "Story",
          description: v === 1 ? "Old words" : "New words",
          scope: extra.scope ?? "shared",
          properties: [
            {
              ...field("status"),
              label: "Status",
              enumValues: ["draft", "active", "old"],
              constraints: { defaultValue: v === 1 ? "active" : "draft" },
            },
            ...(v === 2 ? [field("budget")] : []),
          ],
          ...(extra.path
            ? {
                lifecycle: {
                  property: "status",
                  initialStatus: v === 1 ? "active" : "draft",
                  options: [
                    { key: "draft", category: "open" },
                    { key: "active", category: "active" },
                    { key: "old", category: "done" },
                  ],
                },
              }
            : {}),
        },
      ],
      bentoLayout: [
        {
          widgetType: "section-header",
          pos: { x: 0, y: 0, w: 12, h: 2 },
          config: { title: v === 1 ? "Dev" : "Software" },
        },
      ],
    });
    const said = async (id: string, kind: string) => {
      const [row] = await q<{ about: string; starts: string; first: string }>(
        `select p.ui_hints->>'description' as about, d.constraints->>'defaultValue' as starts, l.default_value #>> '{}' as first
         from profiles p join property_defs d on d.profile_id = p.id and d.slug = 'status'
         join profile_properties l on l.property_def_id = d.id where p.slug = $1`,
        [kind]
      );
      const [home] = await q<{ blocks: Array<{ config: object }> }>(
        `select config->'blocks' as blocks from views where workspace_id = $1 and metadata->>'homeScope' = 'workspace'`,
        [id]
      );
      return { ...row!, home: home!.blocks.map((b) => b.config) };
    };
    const edit = async (id: string, kind: string) => {
      await q(
        `update profiles set ui_hints = jsonb_set(ui_hints, '{description}', '"My words"') where slug = $1`,
        [kind]
      );
      await q(
        `update property_defs d set constraints = jsonb_set(d.constraints, '{defaultValue}', '"old"') from profiles p
         where p.id = d.profile_id and p.slug = $1 and d.slug = 'status'`,
        [kind]
      );
      await q(
        `update views set config = jsonb_set(config, '{blocks,0,config,title}', '"Mine"') where workspace_id = $1`,
        [id]
      );
    };
    const forget = (id: string) =>
      q(
        `update workspaces set settings = settings - 'templateGiven' where id = $1`,
        [id]
      );
    const LINES = (title: string) =>
      [
        'Description of "Story" becomes "New words"',
        `Home block "${title}" becomes "Software"`,
        'Starting value of "Status" (Story) becomes "draft"',
      ].sort();
    /** With no record, a field the space lacks may be one they removed. */
    const BUDGET = 'Field "budget" (Story)';
    const OLD = { about: "Old words", starts: "active", first: null };
    const NEW = { about: "New words", starts: "draft", first: null };

    it("follows the template when nobody edited it, once accepted", async () => {
      const id = await space();
      await pass(id, def("said-new", 1), { accepted: "install" });
      const start = await pass(id, def("said-new", 2));
      expect(await said(id, "said-new")).toEqual({
        ...OLD,
        home: [{ title: "Dev" }],
      });
      expect([...start.waiting].sort()).toEqual(LINES("Dev"));

      const seen = await reconcileWorkspaceFromDefinition({
        workspaceId: id,
        userId: USER,
        definition: def("said-new", 2) as never,
        installedByPackage: "tpl",
        accepted: "update",
        dryRun: true,
      });
      expect([...seen.alsoChanged].sort()).toEqual(LINES("Dev"));
      expect(seen.items.left).toEqual({});

      const report = await pass(id, def("said-new", 2), { accepted: "update" });
      expect(await said(id, "said-new")).toEqual({
        ...NEW,
        home: [{ title: "Software" }],
      });
      expect(templateWaits(report)).toEqual([]);
      expect((await pass(id, def("said-new", 2))).waiting).toEqual([]);
    });

    it.each([true, false])(
      "keeps what a person wrote, and asks when nobody can tell (record: %s)",
      async (known) => {
        const kind = known ? "said-mine" : "said-older";
        const id = await space();
        await pass(id, def(kind, 1), { accepted: "install" });
        await edit(id, kind);
        if (!known) await forget(id);
        const mine = {
          about: "My words",
          starts: "old",
          first: null,
          home: [{ title: "Mine" }],
        };
        const report = await pass(id, def(kind, 2), { accepted: "update" });
        expect(await said(id, kind)).toEqual(mine);
        expect(
          Object.values(report.items.left)
            .map((l) => l.label)
            .sort()
        ).toEqual(known ? LINES("Mine") : [...LINES("Mine"), BUDGET].sort());
        // Nobody can tell whose a changed tile is: it is asked either way.
        expect(templateWaits(report).sort()).toEqual(
          known
            ? ['Home block "Mine" becomes "Software"']
            : [...LINES("Mine"), BUDGET].sort()
        );
        // Left unticked, they stay for good; ticked, the template's.
        for (const yes of [false, true]) {
          await answerTemplateItems(h.db, {
            workspaceId: id,
            packageSlug: "tpl",
            left: report.items.left,
            ticked: () => yes,
          });
          await pass(id, def(kind, 2), { accepted: "update" });
          expect(await said(id, kind)).toEqual(
            yes ? { ...NEW, home: [{ title: "Software" }] } : mine
          );
        }
      }
    );

    it("on a space older than the record, a changed Home tile is still asked about after a start", async () => {
      const id = await space();
      const t = def("said-tile", 1);
      await pass(id, t, { accepted: "install" });
      await edit(id, "said-tile");
      await forget(id);
      // The start writes the first record; the template did not even change.
      await pass(id, t);
      const report = await pass(id, t, { accepted: "update" });
      expect((await said(id, "said-tile")).home).toEqual([{ title: "Mine" }]);
      expect(templateWaits(report)).toContain(
        'Home block "Mine" becomes "Dev"'
      );
    });

    it("a Home tile the person took away is not put back in another's place", async () => {
      const id = await space();
      await pass(id, def("said-gone", 1), { accepted: "install" });
      await pass(id, def("said-gone", 2), { accepted: "update" });
      await q(
        `update views set config = jsonb_set(config, '{blocks,0,config}', '{"title":"Another"}') where workspace_id = $1`,
        [id]
      );
      const report = await pass(id, def("said-gone", 2), {
        accepted: "update",
      });
      expect((await said(id, "said-gone")).home).toEqual([
        { title: "Another" },
      ]);
      expect(Object.values(report.items.left).map((l) => l.why)).toEqual([
        "removed",
      ]);
    });

    it("the first status of a path follows too, and one the person chose stays", async () => {
      for (const mine of [false, true]) {
        const kind = mine ? "path-mine" : "path-new";
        const id = await space();
        await pass(id, def(kind, 1, { path: true }), { accepted: "install" });
        expect((await said(id, kind)).first).toBe("active");
        if (mine)
          await q(
            `update profile_properties l set default_value = '"old"' from property_defs d join profiles p on p.id = d.profile_id
             where l.property_def_id = d.id and p.slug = $1 and d.slug = 'status'`,
            [kind]
          );
        const report = await pass(id, def(kind, 2, { path: true }), {
          accepted: "update",
        });
        expect((await said(id, kind)).first).toBe(mine ? "old" : "draft");
        expect(report.properties.lifecycles!.refused).toEqual([]);
      }
    });

    it("a new field goes on the shared type this template made here, and nowhere wider", async () => {
      const where = async (kind: string) =>
        (
          await q<{ workspace_id: string | null }>(
            `select d.workspace_id from property_defs d join profiles p on p.id = d.profile_id where p.slug = $1 and d.slug = 'budget'`,
            [kind]
          )
        ).map((r) => r.workspace_id);
      const grants = async (kind: string) =>
        (
          await q(
            `select a.workspace_id from space_access a join profiles p on p.id = a.object_id where p.slug = $1`,
            [kind]
          )
        ).length;

      const id = await space();
      await pass(id, def("ours-shared", 1), { accepted: "install" });
      const before = await grants("ours-shared");
      await pass(id, def("ours-shared", 2));
      expect(await where("ours-shared")).toEqual([null]);
      expect(await grants("ours-shared")).toBe(before);

      // Private to one space: the field stays there too.
      await pass(id, def("ours-private", 1, { scope: "workspace" }), {
        accepted: "install",
      });
      await pass(id, def("ours-private", 2, { scope: "workspace" }));
      expect(await where("ours-private")).toEqual([id]);

      // Another template on the same space, and another space's: neither made it.
      await pass(id, def("theirs", 1), { accepted: "install" });
      await pass(id, def("theirs", 2), { accepted: "install", by: "other" });
      expect(await where("theirs")).toEqual([id]);
      await pass(id, def("elsewhere", 1), { accepted: "install" });
      const guest = await space();
      const report = await pass(guest, def("elsewhere", 2), {
        accepted: "install",
      });
      expect(await where("elsewhere")).toEqual([guest]);
      expect((await said(id, "elsewhere")).about).toBe("Old words");
      expect(report.alsoChanged.join()).not.toMatch(/Description|Starting/);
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
