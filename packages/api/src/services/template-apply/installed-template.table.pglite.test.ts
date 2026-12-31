/**
 * What a person meets for each sort of item, over every record a pod may have
 * and everything the catalog may answer about the version it has. One table.
 *
 * Real: the start's proof (`installedForStart`), the re-sync, the record, an
 * accepted update with nothing ticked (PGlite). Faked: the catalog's answer.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const h = vi.hoisted(() => {
  process.env.CONTROL_PLANE_URL = "https://cp.example.test";
  const state = {
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async clientPgModule() {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        state.db = drizzle(client, { schema });
      }
      return {
        db: state.db,
        sql: {
          unsafe: async (text: string, params?: unknown[]) =>
            (await state.client!.query(text, params ?? [])).rows,
        },
        getDb: async () => state.db,
        setCurrentUser: async () => undefined,
        clearCurrentUser: async () => undefined,
        closeDatabase: async () => undefined,
      };
    },
  };
  return state;
});
vi.mock("../../../../database/dist/client-pg.js", () => h.clientPgModule());
vi.mock("../../../../database/src/client-pg.js", () => h.clientPgModule());

import {
  answerTemplateItems,
  AUTOMATIONS_LISTED,
  homeTileKey,
  reconcileWorkspaceFromDefinition,
  templateItemKey as key,
} from "@synap/database";

import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";
import { appliedPackageVersion } from "../applied-package-version.js";
import type { ResolvedWorkspaceTemplate } from "../capabilities/resolve-workspace-template.js";
import { judgeTemplateAutomation } from "../automations/template-automation-row.js";
import { installedForStart } from "./installed-template.js";

const q = async <T = Record<string, unknown>>(
  sql: string,
  params?: unknown[]
) => (await h.client!.query<T>(sql, params)).rows;
const OWNER = randomUUID();
const field = (slug: string) => ({ slug, label: slug, valueType: "string" });
const RECIPE = {
  slug: "recipe",
  displayName: "Recipe",
  scope: "shared",
  properties: [field("course")],
};
const view = (name: string, scopeProfileSlug = "deal") => ({
  name,
  type: "table",
  scopeProfileSlug,
});
const link = (type: string) => ({
  sourceProfileSlug: "deal",
  targetProfileSlug: "deal",
  type,
});
const chore = (name: string) => ({
  key: name,
  name,
  triggerType: "manual",
  triggerConfig: {},
  flowDefinition: { nodes: [], edges: [] },
});
const tile = (text: string) => ({
  widgetType: "text",
  pos: { x: 0, y: 0, w: 2, h: 2 },
  config: { text },
});
const template = (
  fields: string[],
  views: object[],
  links: string[],
  more: { states: string[]; tiles: string[]; menu: string[]; chores: string[] },
  types: object[] = []
) => ({
  workspaceName: "Sales",
  profiles: [
    {
      slug: "deal",
      displayName: "Deal",
      description: "What you sell",
      properties: [
        ...fields.map(field),
        {
          ...field("stage"),
          enumValues: more.states,
          enumOptions: more.states.map((k) => ({
            key: k,
            label: k,
            tone: "success",
          })),
        },
      ],
    },
    RECIPE,
    ...types,
  ],
  views: [view("Deals"), ...views],
  relationDefs: links.map((slug) => ({ slug, displayName: slug })),
  entityLinks: links.map(link),
  bentoLayout: more.tiles.map(tile),
  layoutConfig: {
    sidebarItems: more.menu.map((appId) => ({
      kind: "app",
      appId,
      label: appId,
    })),
  },
  automations: more.chores.map(chore),
  dependencies: [],
});
const OLD = template(
  ["kept", "note", "dropped"],
  [view("Notes"), view("Recipes", "recipe")],
  ["follows"],
  {
    states: ["open", "won", "lost"],
    tiles: ["hello", "bye"],
    menu: ["home", "inbox"],
    chores: ["chase", "digest"],
  }
);
const NEW = template(
  ["kept", "note", "source"],
  [
    view("Notes"),
    view("Won deals"),
    view("Recipes", "recipe"),
    view("Recipe board", "recipe"),
  ],
  ["follows", "near"],
  {
    states: ["open", "won", "lost", "paused"],
    tiles: ["hello", "bye", "news"],
    menu: ["home", "inbox", "board"],
    chores: ["chase", "digest", "report"],
  },
  [{ slug: "invoice", displayName: "Invoice", properties: [] }]
);

/** One item of each sort, by its key on the record. */
const ITEMS = {
  "both, still here: field": key.field("deal", "kept"),
  "only old, removed: field": key.field("deal", "dropped"),
  "only new: type": key.kind("invoice"),
  "only new: field": key.field("deal", "source"),
  "only new: view": key.view("Won deals"),
  "only new: link": key.link("deal->deal:near"),
  "removed: field": key.field("deal", "note"),
  "removed: view": key.view("Notes"),
  "removed: link": key.link("deal->deal:follows"),
  "removed: value": key.about("deal"),
  "only new: state": key.state("deal", "stage", "paused"),
  "removed: state": key.state("deal", "stage", "lost"),
  "removed: a state's colour": key.statePart("tone", "deal", "stage", "won"),
  "only new: Home tile": key.home(
    homeTileKey({ kind: "widget", ...tile("news") })
  ),
  "removed: Home tile": key.home(
    homeTileKey({ kind: "widget", ...tile("bye") })
  ),
  "only new: menu item": key.menu("app:board"),
  "removed: menu item": key.menu("app:inbox"),
  "only new: automation": key.automation(chore("report")),
  "deleted: automation": key.automation(chore("digest")),
  "archived: automation": key.automation(chore("chase")),
  "passed over: view": key.view("Recipes"),
  "passed over, only new: view": key.view("Recipe board"),
};
type Item = keyof typeof ITEMS;

const versionOf = (d: object) => appliedPackageVersion(d as never);
const resolved = (d: object) =>
  ({
    source: "cache",
    version: versionOf(d),
    dependencies: [],
    packageDefinition: { ...d, _meta: { slug: "crm" } },
    workspaceDefinition: d,
  }) as unknown as ResolvedWorkspaceTemplate;

const RECORDS = ["none", "main's", "complete"] as const;
const VERSIONS = {
  // The first start is on the version the space has, the next on the new one.
  "proven, own version first": { recorded: versionOf(OLD), own: true },
  // Software and templates arrive at the same start.
  "proven, both at once": { recorded: versionOf(OLD), answers: OLD },
  unproven: { recorded: "h-other", answers: OLD },
  gone: { recorded: versionOf(OLD) },
} as Record<string, { recorded: string; own?: boolean; answers?: object }>;

let answers: object | undefined;
beforeAll(async () => {
  await h.clientPgModule();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(`insert into users (id, email) values ($1, 'o@x.test')`, [OWNER]);
  vi.stubGlobal("fetch", async () =>
    answers
      ? Response.json({ package: { slug: "crm", definition: answers } })
      : new Response("no", { status: 404 })
  );
}, 120_000);
afterAll(() => vi.unstubAllGlobals());

const KINDS_OF_MAIN = /^(kind|field|state|view|home|menu):/;

/** The space as the person left it, with the record of that sort. */
async function removeOneOfEach(
  id: string,
  record: (typeof RECORDS)[number]
): Promise<void> {
  // The type of the other space is not usable here, nor what is on it.
  await q(`delete from views where name = 'Recipes'`);
  await q(
    `delete from space_access a using profiles p where p.id = a.object_id and p.slug = 'recipe' and a.workspace_id = $1`,
    [id]
  );
  const [stored] = await q<{ r: any }>(
    `select settings->'templateGiven'->'crm' as r from workspaces where id = $1`,
    [id]
  );
  const { given, unsure, knows } = stored!.r;
  for (const k of Object.keys(given))
    if (k.includes("recipe") || k === key.view("Recipes")) delete given[k];
  const records = {
    none: undefined,
    // It kept six kinds of key, and passed over the view without a word.
    "main's": {
      given: Object.fromEntries(
        Object.entries(given).filter(([k]) => KINDS_OF_MAIN.test(k))
      ),
      unsure: [key.kind("recipe")],
    },
    complete: {
      given: {
        ...given,
        [AUTOMATIONS_LISTED]: "",
        [key.automation(chore("chase"))]: "",
        [key.automation(chore("digest"))]: "",
      },
      unsure: [...unsure, key.kind("recipe"), key.view("Recipes")].sort(),
      knows,
    },
  };
  await q(
    `update workspaces set settings = (settings - 'templateGiven') || $2::jsonb where id = $1`,
    [
      id,
      JSON.stringify(
        records[record] ? { templateGiven: { crm: records[record] } } : {}
      ),
    ]
  );

  // The person removes one of each; nothing but the space itself tells.
  await q(`delete from events`);
  await q(
    `delete from profile_properties l using property_defs d where d.id = l.property_def_id and d.slug in ('note','dropped')`
  );
  await q(`delete from property_defs where slug in ('note','dropped')`);
  await q(`delete from views where name = 'Notes'`);
  await q(`delete from profile_relations`);
  await q(
    `update profiles set ui_hints = ui_hints - 'description' where slug = 'deal'`
  );

  await q(
    `update property_defs set constraints = constraints || $1::jsonb where slug = 'stage'`,
    [
      JSON.stringify({
        enum: ["open", "won"],
        enumOptions: [
          { key: "open", label: "open", tone: "success" },
          { key: "won", label: "won" },
        ],
      }),
    ]
  );
  await q(
    `update views set config = jsonb_set(config, '{blocks}', (select jsonb_agg(b) from jsonb_array_elements(config->'blocks') b where b::text not like '%bye%')) where type = 'bento' and workspace_id = $1`,
    [id]
  );
  await q(
    `update workspaces set settings = jsonb_set(settings, '{layout,sidebarItems}', (select jsonb_agg(m) from jsonb_array_elements(settings->'layout'->'sidebarItems') m where m->>'appId' <> 'inbox')) where id = $1`,
    [id]
  );
  // The app's delete archives; one deleted for good leaves no row.
  await q(
    `insert into automations (id, workspace_id, created_by, name, status, trigger_type, trigger_config, flow_definition, metadata)
     values (gen_random_uuid(), $1, $2, 'chase', 'archived', 'manual', '{}'::jsonb, '{"nodes":[],"edges":[]}'::jsonb,
             '{"templateKey":"chase","installedByPackage":"crm"}'::jsonb)`,
    [id, OWNER]
  );
}

async function meets(
  record: (typeof RECORDS)[number] | "first install",
  version: string,
  asExtension: boolean
): Promise<Record<Item, string>> {
  const { recorded, own } = VERSIONS[version]!;
  answers = VERSIONS[version]!.answers;
  for (const t of [
    "events",
    "views",
    "profile_relations",
    "relation_defs",
    "profile_properties",
    "property_defs",
    "space_access",
    "profiles",
    "automations",
    "workspaces",
  ])
    await q(`delete from ${t}`);
  const id = randomUUID();
  const made = async (space: string, slug: string, state: object) =>
    q(
      `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,$2,$3,$2,$4::jsonb)`,
      [
        space,
        slug,
        OWNER,
        JSON.stringify({
          template: { slug, version: "v", state: "active", at: "t", ...state },
        }),
      ]
    );
  const pass = (
    definition: object,
    more: object = {},
    space = id,
    slug = "crm"
  ) =>
    reconcileWorkspaceFromDefinition({
      workspaceId: space,
      userId: OWNER,
      definition: definition as never,
      installedByPackage: slug,
      ...more,
    });
  const kitchen = randomUUID();
  await made(kitchen, "kitchen", {});
  await pass(
    { profiles: [RECIPE] },
    { accepted: "install" },
    kitchen,
    "kitchen"
  );
  await (asExtension
    ? made(id, "sales", {
        packs: [{ slug: "crm", version: recorded, installedAt: "t" }],
      })
    : made(id, "crm", { version: recorded }));
  if (record !== "first install") await pass(OLD, { accepted: "install" });

  if (record !== "first install") await removeOneOfEach(id, record);

  const start = async (definition: object) =>
    pass(
      definition,
      await installedForStart({
        workspaceId: id,
        slug: "crm",
        resolved: resolved(definition),
        layer: (d) => d,
      })
    );
  if (record === "first install") await pass(NEW, { accepted: "install" });
  else {
    if (own) await start(OLD);
    await start(NEW);
  }

  const really = async (item: string): Promise<boolean> => {
    const [sort, rest] = [
      item.slice(0, item.indexOf(":")),
      item.slice(item.indexOf(":") + 1),
    ];
    const sql = {
      kind: `select 1 from profiles where slug = $1`,
      field: `select 1 from property_defs where 'deal.' || slug = $1`,
      view: `select 1 from views where name = $1`,
      link: `select 1 from profile_relations r join relation_defs d on d.id = r.relation_def_id where 'deal->deal:' || d.slug = $1`,
      about: `select 1 from profiles where slug = $1 and ui_hints ? 'description'`,
      state: `select 1 from property_defs d, jsonb_array_elements(d.constraints->'enumOptions') o where 'deal.' || d.slug || '.' || (o->>'key') = $1`,
      tone: `select 1 from property_defs d, jsonb_array_elements(d.constraints->'enumOptions') o where 'deal.' || d.slug || '.' || (o->>'key') = $1 and o ? 'tone'`,
      home: `select 1 from views where type = 'bento' and $1::text <> '' and config::text like $2::text`,
      menu: `select 1 from workspaces, jsonb_array_elements(settings->'layout'->'sidebarItems') m where 'app:' || (m->>'appId') = $1`,
    }[sort]!;
    if (!sql) return false;
    if (sort === "home")
      return (
        (
          await q(sql, [
            rest,
            item === ITEMS["removed: Home tile"] ? "%bye%" : "%news%",
          ])
        ).length > 0
      );
    return (await q(sql, [rest])).length > 0;
  };
  const out = {} as Record<Item, string>;
  const entries = Object.entries(ITEMS) as Array<[Item, string]>;
  const alone = new Set<string>();
  for (const [, k] of entries) if (await really(k)) alone.add(k);
  const page = (await pass(NEW, { accepted: "update", dryRun: true })).items;
  await pass(NEW, { accepted: "update" });
  for (const [item, k] of entries) {
    if (item.startsWith("passed over")) continue;
    if (item.endsWith("automation")) {
      // Layer 2 brings them, by this verdict, which the page reads too.
      const name = k.slice(k.indexOf(":") + 1);
      const { verdict } = await judgeTemplateAutomation({
        workspaceId: id,
        packageSlug: "crm",
        automation: chore(name),
        playbooks: [],
        beforeUpdate: record !== "first install",
      });
      out[item] =
        verdict === "create"
          ? "arrives"
          : verdict === "unsure"
            ? "asks"
            : "stays away";
      continue;
    }
    out[item] = item.startsWith("both")
      ? (await really(k))
        ? "here"
        : "LOST"
      : alone.has(k)
        ? record === "first install"
          ? "arrives"
          : "arrives alone"
        : (await really(k))
          ? "arrives"
          : page.left[k]?.why === "unsure"
            ? "asks"
            : page.left[k]
              ? `stays away (${page.left[k]!.why})`
              : "stays away";
  }
  // They let this space use the other's type: what was passed over is next.
  await answerTemplateItems(h.db, {
    workspaceId: id,
    packageSlug: "crm",
    left: page.left,
    ticked: (k) => k === key.kind("recipe"),
  });
  await pass(NEW, { accepted: "update" });
  const then = (await pass(NEW, { accepted: "update", dryRun: true })).items;
  for (const [item, k] of entries)
    if (item.startsWith("passed over"))
      out[item] = (await really(k))
        ? "arrives"
        : then.left[k]?.why === "unsure"
          ? "asks"
          : `stays away${then.left[k] ? ` (${then.left[k]!.why})` : ""}`;
  return out;
}

const HERE = "here";
/** At the start, with no yes (founder: new types and fields arrive alone). */
const ALONE = "arrives alone";
/** With the install, or the update a person accepts and nothing ticked. */
const YES = "arrives";
const ASKS = "asks";
const AWAY = "stays away";
/** The same, and the page offers it: "Removed here: tick it to bring it back". */
const OFFERED = "stays away (removed)";

/** Per item: a line per answer of the catalog, a column per record. */
const EXPECTED: Record<Item, string[][]> = {
  //  record: none, main's, complete
  //  lines: proven (own version first), proven (both at once), unproven, gone
  "both, still here: field": [
    [HERE, HERE, HERE],
    [HERE, HERE, HERE],
    [HERE, HERE, HERE],
    [HERE, HERE, HERE],
  ],
  "only old, removed: field": [
    [AWAY, AWAY, AWAY],
    [AWAY, AWAY, AWAY],
    [AWAY, AWAY, AWAY],
    [AWAY, AWAY, AWAY],
  ],
  "only new: type": [
    [ALONE, ALONE, ALONE],
    [ASKS, ALONE, ALONE],
    [ASKS, ALONE, ALONE],
    [ASKS, ALONE, ALONE],
  ],
  "only new: field": [
    [ALONE, ALONE, ALONE],
    [ASKS, ALONE, ALONE],
    [ASKS, ALONE, ALONE],
    [ASKS, ALONE, ALONE],
  ],
  "only new: view": [
    [YES, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
  ],
  "only new: link": [
    [YES, YES, YES],
    [ASKS, ASKS, YES],
    [ASKS, ASKS, YES],
    [ASKS, ASKS, YES],
  ],
  "removed: field": [
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
  ],
  "removed: view": [
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
  ],
  "removed: link": [
    [ASKS, ASKS, OFFERED],
    [ASKS, ASKS, OFFERED],
    [ASKS, ASKS, OFFERED],
    [ASKS, ASKS, OFFERED],
  ],
  "removed: value": [
    [ASKS, ASKS, AWAY],
    [ASKS, ASKS, AWAY],
    [ASKS, ASKS, AWAY],
    [ASKS, ASKS, AWAY],
  ],
  "only new: state": [
    [YES, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
  ],
  "removed: state": [
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
  ],
  "removed: a state's colour": [
    [OFFERED, OFFERED, OFFERED],
    [OFFERED, OFFERED, OFFERED],
    [ASKS, ASKS, OFFERED],
    [ASKS, ASKS, OFFERED],
  ],
  "only new: Home tile": [
    [YES, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
  ],
  "removed: Home tile": [
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
  ],
  "only new: menu item": [
    [YES, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
    [ASKS, YES, YES],
  ],
  "removed: menu item": [
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
    [ASKS, OFFERED, OFFERED],
  ],
  "only new: automation": [
    [YES, YES, YES],
    [ASKS, ASKS, YES],
    [ASKS, ASKS, YES],
    [ASKS, ASKS, YES],
  ],
  "deleted: automation": [
    [ASKS, ASKS, AWAY],
    [ASKS, ASKS, AWAY],
    [ASKS, ASKS, AWAY],
    [ASKS, ASKS, AWAY],
  ],
  "archived: automation": [
    [AWAY, AWAY, AWAY],
    [AWAY, AWAY, AWAY],
    [AWAY, AWAY, AWAY],
    [AWAY, AWAY, AWAY],
  ],
  "passed over: view": [
    [ASKS, ASKS, ASKS],
    [ASKS, ASKS, ASKS],
    [ASKS, ASKS, ASKS],
    [ASKS, ASKS, ASKS],
  ],
  "passed over, only new: view": [
    [YES, YES, YES],
    [ASKS, ASKS, YES],
    [ASKS, ASKS, YES],
    [ASKS, ASKS, YES],
  ],
};

describe.each([
  ["the space's own template", false],
  ["an extension on an existing space", true],
])("what a person meets for each sort of item: %s", (_, asExtension) => {
  it.each(
    Object.keys(VERSIONS).flatMap((version, line) =>
      RECORDS.map((record, column) => ({ version, record, line, column }))
    )
  )(
    "version $version, record $record",
    async ({ version, record, line, column }) => {
      const expected = Object.fromEntries(
        Object.entries(EXPECTED).map(([item, cells]) => [
          item,
          cells[line]![column],
        ])
      );
      expect(await meets(record, version, asExtension)).toEqual(expected);
    },
    120_000
  );

  it("a first install brings everything, and asks nothing", async () => {
    const all = await meets("first install", "gone", asExtension);
    const { "both, still here: field": here, "only old, removed: field": old } =
      all;
    expect([here, old]).toEqual([HERE, AWAY]);
    for (const [item, answer] of Object.entries(all))
      if (!item.startsWith("both") && !item.startsWith("only old"))
        expect(answer, item).toBe(YES);
  });
});
