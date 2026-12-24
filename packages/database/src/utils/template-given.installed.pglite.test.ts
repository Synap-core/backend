/**
 * A space older than the record of what its template gave, whose installed
 * version is proven: the record is written from that version at its first
 * start, and the space then behaves like one that always had it.
 *
 * Real: the reconcile and the database (PGlite). The proof itself is the
 * caller's (`installed-template.pglite.test.ts`, @synap/api).
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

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
import { pgliteTableDdl } from "../testing/pglite-table-ddl.js";
import {
  reconcileWorkspaceFromDefinition,
  type ReconcileOptions,
} from "./reconcile-workspace-from-definition.js";
import {
  KIND_NAME_STAMP_KEY,
  VIEW_NAME_STAMP_KEY,
} from "./template-item-name.js";
import { createUnifiedEvent } from "./create-unified-event.js";
import { readTemplateNames } from "./template-names.js";
import {
  AUTOMATIONS_LISTED,
  TEMPLATE_RECORD_KINDS,
  templateItemKey as key,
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

const VERSION_1 = {
  profiles: [
    {
      slug: "deal",
      displayName: "Deal",
      description: "What you sell",
      properties: [
        { slug: "amount", label: "Amount", valueType: "number" },
        { slug: "note", label: "Note", valueType: "string" },
        {
          slug: "stage",
          label: "Stage",
          valueType: "string",
          enumValues: ["open", "won", "lost"],
          enumOptions: [
            { key: "open", label: "Open", color: "blue" },
            { key: "won", label: "Won", color: "green" },
            { key: "lost", label: "Lost", color: "red" },
          ],
          constraints: { defaultValue: "open" },
        },
      ],
    },
    { slug: "quote", displayName: "Quote", properties: [] },
  ],
  views: [
    { name: "Deals", type: "table", scopeProfileSlug: "deal" },
    { name: "Notes", type: "whiteboard" },
  ],
  bentoLayout: [
    { widgetType: "clock", pos: { x: 0, y: 0, w: 2, h: 2 }, config: {} },
    {
      widgetType: "text",
      pos: { x: 2, y: 0, w: 2, h: 2 },
      config: { text: "Hi" },
    },
  ],
  layoutConfig: {
    sidebarItems: [
      { kind: "profile", profileSlug: "deal" },
      { kind: "profile", profileSlug: "quote" },
    ],
  },
};
const [DEAL, QUOTE] = VERSION_1.profiles as [any, any];
/** Everything of version 1, changed a little, and one new thing of each sort. */
const VERSION_2 = {
  ...VERSION_1,
  profiles: [
    {
      ...DEAL,
      description: "What you sell, and to whom",
      properties: [
        ...DEAL.properties.slice(0, 2),
        {
          ...DEAL.properties[2],
          enumValues: ["open", "won", "lost", "paused"],
          enumOptions: [
            { key: "open", label: "New", color: "blue" },
            { key: "won", label: "Signed", color: "green" },
            { key: "lost", label: "Lost", color: "grey" },
            { key: "paused", label: "Paused", color: "grey" },
          ],
        },
        { slug: "source", label: "Source", valueType: "string" },
      ],
    },
    QUOTE,
    { slug: "invoice", displayName: "Invoice", properties: [] },
  ],
  views: [...VERSION_1.views, { name: "Won deals", type: "whiteboard" }],
  layoutConfig: {
    sidebarItems: [
      ...VERSION_1.layoutConfig.sidebarItems,
      { kind: "profile", profileSlug: "invoice" },
    ],
  },
};

const SLUG = "tpl";
let WS = "";
type Installed = NonNullable<ReconcileOptions["installed"]>;
const apply = (definition: unknown, opts: Partial<ReconcileOptions> = {}) =>
  reconcileWorkspaceFromDefinition({
    workspaceId: WS,
    userId: USER,
    definition: definition as never,
    installedByPackage: SLUG,
    ...opts,
  });
/** The first start of the new software on this version. */
const firstStart = (
  definition: unknown = VERSION_1,
  installed: Partial<Installed> = {}
) =>
  apply(definition, {
    installed: {
      definition: VERSION_1 as never,
      automations: { here: ["automation:chase"], missing: [] },
      current: true,
      ...installed,
    },
  });
const record = async (): Promise<TemplateGiven> =>
  (
    await q<{ r: TemplateGiven }>(
      `select settings->'templateGiven'->$2::text as r from workspaces where id = $1`,
      [WS, SLUG]
    )
  )[0]!.r;
const forget = () =>
  q(
    `update workspaces set settings = settings - 'templateGiven' where id = $1`,
    [WS]
  );
const stage = async () =>
  (
    await q<{ c: { enumOptions: any[]; enum: string[] } }>(
      `select constraints as c from property_defs where slug = 'stage'`
    )
  )[0]!.c;
const setStage = async (options: any[]) =>
  q(
    `update property_defs set constraints = constraints || $1::jsonb where slug = 'stage'`,
    [JSON.stringify({ enumOptions: options, enum: options.map((o) => o.key) })]
  );
/** A board's creation, in the event log. */
const createdBoard = (
  name: string,
  id: string,
  workspaceId = WS,
  { by = SLUG, daysAgo = 0 }: { by?: string | null; daysAgo?: number } = {}
) => {
  // As a repository writes it (`BaseRepository.emitCompleted`).
  const event = createUnifiedEvent({
    subjectType: "view",
    action: "create",
    phase: "completed",
    subjectId: id,
    data: {
      id,
      name,
      workspaceId,
      metadata: by ? { installedByPackage: by } : {},
    },
    userId: USER,
  });
  return q(
    `insert into events (id, timestamp, type, subject_id, subject_type, data, user_id)
     values (gen_random_uuid(), now() - $5::int * interval '1 day', $4, $1, 'view', $2::jsonb, $3)`,
    [id, JSON.stringify(event.data), USER, event.type, daysAgo]
  );
};
/** The person's edits, one of each sort. Only the board leaves a trace: the
 * event of its creation, which the install above really wrote. */
async function edit() {
  await q(`delete from property_defs where slug = 'note'`);
  await q(`delete from views where name = 'Notes'`);
  const { enumOptions } = await stage();
  await setStage(
    enumOptions
      .filter((o) => o.key !== "lost")
      .map((o) => (o.key === "won" ? { ...o, label: "Closed" } : o))
  );
  await q(
    `update workspaces set settings = jsonb_set(settings, '{layout,sidebarItems}', '[{"kind":"profile","profileSlug":"deal"}]'::jsonb) where id = $1`,
    [WS]
  );
}

beforeEach(async () => {
  for (const t of [
    "events",
    "views",
    "profile_properties",
    "property_defs",
    "space_access",
    "profiles",
    "workspaces",
  ])
    await q(`delete from ${t}`);
  WS = globalThis.crypto.randomUUID();
  await q(
    `insert into workspaces (id, name, owner_id, package_slug, settings) values ($1,'Sales',$2,$3,$4::jsonb)`,
    [
      WS,
      USER,
      SLUG,
      JSON.stringify({ packageSlug: SLUG, packageVersion: "h-1" }),
    ]
  );
  await apply(VERSION_1, { accepted: "install" });
});

const lines = (r: { items: { left: Record<string, { why: string }> } }) =>
  Object.fromEntries(Object.entries(r.items.left).map(([k, v]) => [k, v.why]));

describe("a space older than the record, on a proven version", () => {
  it("gets the record a new pod has after the same edits; what is gone without a trace is unsure", async () => {
    await edit();
    // A new pod's next start writes nothing new on its record.
    await apply(VERSION_1);
    const { given, unsure } = await record();
    expect(unsure).toEqual([]);
    await forget();
    await firstStart();
    const filled = await record();
    const NO_TRACE = [
      key.field("deal", "note"),
      key.menu("profile:quote"),
      key.state("deal", "stage", "lost"),
    ];
    expect(filled.unsure).toEqual(NO_TRACE);
    const {
      [AUTOMATIONS_LISTED]: _l,
      "automation:chase": chase,
      ...rest
    } = filled.given;
    expect(chase).toBe("");
    const { [AUTOMATIONS_LISTED]: _m, ...expected } = given;
    for (const k of NO_TRACE) delete expected[k];
    expect(rest).toEqual(expected);
  });

  it("the next version is then asked about like on a new pod: what is new arrives, what they removed or changed is theirs", async () => {
    await edit();
    await apply(VERSION_1);
    const newPod = await apply(VERSION_2, { accepted: "update", dryRun: true });
    await forget();
    await firstStart();
    const r = await apply(VERSION_2, { accepted: "update", dryRun: true });
    expect(Object.keys(lines(r))).toEqual(Object.keys(lines(newPod)));
    expect(r.items.added).toEqual(newPod.items.added);
    expect(lines(r)).toMatchObject({
      [key.field("deal", "note")]: "unsure",
      [key.view("Notes")]: "removed",
      [key.state("deal", "stage", "lost")]: "unsure",
      [key.menu("profile:quote")]: "unsure",
      "label:deal.stage.won": "edited",
    });
    for (const k of [
      key.field("deal", "source"),
      key.kind("invoice"),
      key.view("Won deals"),
      key.state("deal", "stage", "paused"),
    ])
      expect(r.items.added, k).toHaveProperty([k]);
    expect(Object.values(lines(r))).not.toContain("maybe-edited");
  });

  it("what the former software never made is asked about, never called removed", async () => {
    // The version was recorded, and then these were not made.
    await q(`delete from events`);
    await q(`delete from views where name = 'Notes'`);
    await q(
      `update views set config = jsonb_set(config, '{blocks}', '[]'::jsonb) where type = 'bento'`
    );
    // A board of that name in another space, or here under another name, is
    // no trace of it.
    await createdBoard(
      "Notes",
      globalThis.crypto.randomUUID(),
      globalThis.crypto.randomUUID()
    );
    const [deals] = await q<{ id: string }>(
      `select id from views where name = 'Deals'`
    );
    await createdBoard("Notes", deals!.id);
    // Nor is a person's own, another package's, or one from long ago.
    const gone = () => globalThis.crypto.randomUUID();
    await createdBoard("Notes", gone(), WS, { by: null });
    await createdBoard("Notes", gone(), WS, { by: "other" });
    await createdBoard("Notes", gone(), WS, { daysAgo: 400 });
    await forget();
    const { recorded } = await firstStart(VERSION_1, {
      automations: { here: [], missing: ["automation:chase"] },
    });
    expect(recorded).toMatchObject({ removed: 0 });
    const { given, unsure } = await record();
    for (const k of [key.view("Notes"), "automation:chase"]) {
      expect(unsure).toContain(k);
      expect(given).not.toHaveProperty([k]);
    }
    expect(unsure.filter((k) => k.startsWith("home:"))).toHaveLength(2);
    const r = await apply(VERSION_2, { accepted: "update", dryRun: true });
    expect(Object.values(lines(r))).not.toContain("removed");
  });

  it("a colour they cleared stays cleared, and is offered", async () => {
    const toned = (definition: typeof VERSION_1) => ({
      ...definition,
      profiles: definition.profiles.map((p: any) => ({
        ...p,
        properties: p.properties.map((f: any) =>
          f.enumOptions
            ? {
                ...f,
                enumOptions: f.enumOptions.map((o: any) => ({
                  ...o,
                  tone: "success",
                })),
              }
            : f
        ),
      })),
    });
    const one = toned(VERSION_1);
    await apply(one, { accepted: "install" });
    const { enumOptions } = await stage();
    await setStage(
      enumOptions.map(({ tone, ...o }) =>
        o.key === "won" ? o : { ...o, tone }
      )
    );
    await forget();
    await firstStart(one, { definition: one as never });
    const colour = key.statePart("tone", "deal", "stage", "won");
    expect((await record()).given[colour]).toBe("success");
    const r = await apply(toned(VERSION_2 as never), { accepted: "update" });
    expect(lines(r)).toEqual({ [colour]: "removed" });
    const won = (await stage()).enumOptions.find((o) => o.key === "won");
    expect(won).toMatchObject({ label: "Signed" });
    expect(won).not.toHaveProperty("tone");
  });

  it("single values that are not here: asked, unless the former software wrote them at every start", async () => {
    const one = {
      ...VERSION_1,
      profiles: [
        {
          ...DEAL,
          uiHints: { presentation: { shape: "card" } },
          properties: DEAL.properties.map((p: any) =>
            p.slug === "amount" ? { ...p, role: "amount" } : p
          ),
        },
        QUOTE,
      ],
    };
    await apply(one, { accepted: "install" });
    await q(
      `update profiles set ui_hints = ui_hints - 'description' - 'presentation' where slug = 'deal'`
    );
    await q(
      `update property_defs set constraints = constraints - 'defaultValue' where slug = 'stage'`
    );
    const roleOf = async () =>
      (
        await q<{ r: string | null }>(
          `select l.semantic_role as r from profile_properties l join property_defs d on d.id = l.property_def_id where d.slug = 'amount'`
        )
      )[0]!.r;
    expect(await roleOf()).toBe("amount");
    await q(`update profile_properties set semantic_role = null`);
    await forget();
    await firstStart(one, { definition: one as never });
    const { given } = await record();
    const role = key.role("deal", "amount");
    const about = key.about("deal");
    const starts = key.starts("deal", "stage");
    expect(given).toMatchObject({ [about]: "", [starts]: "", [role]: "" });
    // What the template says nothing of has no key.
    expect(given).not.toHaveProperty([key.about("quote")]);
    expect(given).not.toHaveProperty([key.look("quote")]);

    const r = await apply(one, { accepted: "update" });
    expect(lines(r)).toMatchObject({
      [about]: "unsure",
      [starts]: "unsure",
      [role]: "unsure",
    });
    expect(await roleOf()).toBeNull();
    const [deal] = await q<{ h: Record<string, unknown> }>(
      `select ui_hints as h from profiles where slug = 'deal'`
    );
    expect(deal!.h).not.toHaveProperty("description");
    expect(await stage()).not.toHaveProperty("defaultValue");
    // The look was written again at every start: cleared, and known as such.
    expect(given[key.look("deal")]).toBeTruthy();
    // The template says what it said before: it stays away, with no line.
    expect(lines(r)).not.toHaveProperty([key.look("deal")]);
    expect(deal!.h).not.toHaveProperty("presentation");
  });

  it("where a field points, a type's path, a kind of link, a required mark: cleared where the former software refilled them, else asked", async () => {
    const one = {
      profiles: [
        {
          slug: "ticket",
          displayName: "Ticket",
          properties: [
            {
              slug: "parent",
              label: "Parent",
              valueType: "entity_id",
              targetProfileSlug: "ticket",
              relation: "follows",
            },
            {
              slug: "status",
              label: "Status",
              valueType: "string",
              enumValues: ["todo", "done"],
            },
          ],
          lifecycle: {
            property: "status",
            initialStatus: "todo",
            options: [
              { key: "todo", label: "To do", category: "open" },
              { key: "done", label: "Done", category: "done" },
            ],
          },
        },
      ],
      relationDefs: [{ slug: "follows", displayName: "Follows" }],
      entityLinks: [
        {
          sourceProfileSlug: "ticket",
          targetProfileSlug: "ticket",
          type: "follows",
          required: true,
        },
      ],
    };
    await apply(one, { accepted: "install" });
    const now = async () =>
      (
        await q<Record<string, unknown>>(
          `select (select target_profile_id is not null from property_defs where slug = 'parent') as points,
                  (select relation_def_id is not null from property_defs where slug = 'parent') as links,
                  (select bool_or(is_lifecycle) from profile_properties l join profiles p on p.id = l.profile_id where p.slug = 'ticket') as path,
                  (select metadata->>'required' from profile_relations limit 1) as required`
        )
      )[0]!;
    expect(await now()).toEqual({
      points: true,
      links: true,
      path: true,
      required: "true",
    });
    await q(
      `update property_defs set target_profile_id = null, relation_def_id = null where slug = 'parent'`
    );
    await q(
      `update profile_properties set is_lifecycle = false, default_value = null`
    );
    await q(`update profile_relations set metadata = '{}'::jsonb`);
    const cleared = await now();
    await forget();
    await firstStart(one, { definition: one as never });

    const required = key.required("ticket->ticket:follows");
    expect((await record()).given).toMatchObject({
      [key.points("ticket", "parent")]: "ticket",
      [key.path("ticket")]: "status",
      [key.links("ticket", "parent")]: "",
      [required]: "",
    });
    const r = await apply(one, { accepted: "update" });
    expect(lines(r)).toMatchObject({
      [key.links("ticket", "parent")]: "unsure",
      [required]: "unsure",
    });
    // The template says what it said before: these stay away, with no line.
    expect(lines(r)).not.toHaveProperty([key.points("ticket", "parent")]);
    expect(lines(r)).not.toHaveProperty([key.path("ticket")]);
    expect(await now()).toEqual(cleared);
  });

  it.each([
    ["the field was the path already", true],
    ["the field becomes the path in the new version", false],
  ])(
    "a first status they cleared is asked, never written: %s",
    async (_, pathBefore) => {
      const version = (first: string, path: boolean) => ({
        profiles: [
          {
            slug: "story",
            displayName: "Story",
            properties: [
              {
                slug: "status",
                label: "Status",
                valueType: "string",
                enumValues: ["active", "draft", "done"],
                // The field has its own copy: on a path, nothing reads it.
                constraints: { defaultValue: "active" },
              },
            ],
            ...(path
              ? {
                  lifecycle: {
                    property: "status",
                    initialStatus: first,
                    options: [
                      { key: "active", label: "Active", category: "open" },
                      { key: "draft", label: "Draft", category: "open" },
                      { key: "done", label: "Done", category: "done" },
                    ],
                  },
                }
              : {}),
          },
        ],
      });
      const one = version("active", pathBefore);
      await apply(one, { accepted: "install" });
      await q(
        pathBefore
          ? `update profile_properties set default_value = null`
          : `update property_defs set constraints = constraints - 'defaultValue' where slug = 'status'`
      );
      await forget();
      await firstStart(one, { definition: one as never });
      const starts = key.starts("story", "status");
      expect((await record()).given[starts]).toBe("");

      const r = await apply(version("draft", true), { accepted: "update" });
      expect(lines(r)).toMatchObject({ [starts]: "unsure" });
      const [now] = await q<{ first: string | null; path: boolean }>(
        `select l.default_value as first, l.is_lifecycle as path from profile_properties l join property_defs d on d.id = l.property_def_id where d.slug = 'status'`
      );
      expect(now).toEqual({ first: null, path: true });
    }
  );

  it("a board that comes from another template, and is not here, is asked about", async () => {
    await forget();
    const withMoved = {
      ...VERSION_1,
      views: [
        ...VERSION_1.views,
        { name: "Came over", type: "whiteboard", movedFrom: "other" },
      ],
    };
    await firstStart(withMoved, { definition: withMoved as never });
    expect((await record()).unsure).toEqual([key.view("Came over")]);
  });

  it("the catalog did not answer: nothing is recorded, and the next start does it", async () => {
    await edit();
    await forget();
    await apply(VERSION_1, { recordLater: true });
    expect(await record()).toBeNull();
    expect((await firstStart()).recorded).toMatchObject({ edited: 1 });
    // An accepted update writes its own record, whatever the catalog did.
    await forget();
    await apply(VERSION_1, { recordLater: true, accepted: "update" });
    expect(await record()).not.toBeNull();
  });

  it("the accepted update keeps every edit and brings the rest", async () => {
    await edit();
    await forget();
    await firstStart();
    await apply(VERSION_2, { accepted: "update" });
    const { enumOptions } = await stage();
    expect(enumOptions.map((o) => [o.key, o.label])).toEqual([
      ["open", "New"],
      ["won", "Closed"],
      ["paused", "Paused"],
    ]);
    const slugs = (
      await q<{ slug: string }>(`select slug from property_defs order by slug`)
    ).map((x) => x.slug);
    expect(slugs).toContain("source");
    expect(slugs).not.toContain("note");
    const names = (await q<{ name: string }>(`select name from views`)).map(
      (v) => v.name
    );
    expect(names).toContain("Won deals");
    expect(names).not.toContain("Notes");
  });

  it("started twice before the template changes: the record of the first start stays, and a removal in between is theirs", async () => {
    await edit();
    await forget();
    await firstStart();
    const first = await record();
    await firstStart();
    expect(await record()).toEqual(first);
    await q(`delete from property_defs where slug = 'amount'`);
    await firstStart();
    expect(
      lines(await apply(VERSION_2, { accepted: "update", dryRun: true }))
    ).toMatchObject({
      [key.field("deal", "amount")]: "removed",
    });
  });

  it("behind: what only the later version has is asked, since a former start may have brought it", async () => {
    await edit();
    await forget();
    await firstStart(VERSION_2, { current: false });
    const r = await apply(VERSION_2, { accepted: "update", dryRun: true });
    expect(lines(r)).toMatchObject({
      [key.field("deal", "source")]: "unsure",
      [key.kind("invoice")]: "unsure",
      [key.view("Won deals")]: "unsure",
      [key.state("deal", "stage", "paused")]: "unsure",
      // Known all the same, from the version it has.
      [key.view("Notes")]: "removed",
      "label:deal.stage.won": "edited",
    });
    expect((await record()).given).not.toHaveProperty([AUTOMATIONS_LISTED]);
    // The start itself brought none of them.
    expect(
      await q(`select 1 from property_defs where slug = 'source'`)
    ).toEqual([]);
  });

  it("behind: a value only the later version says something of is never taken for new", async () => {
    const later = {
      ...VERSION_2,
      profiles: VERSION_2.profiles.map((p: any) =>
        p.slug === "quote"
          ? { ...p, description: "What you offer" }
          : {
              ...p,
              // Its states say what they are for the first time.
              properties: p.properties.map((f: any) =>
                f.enumOptions
                  ? {
                      ...f,
                      enumOptions: f.enumOptions.map((o: any) => ({
                        ...o,
                        category: o.key === "won" ? "done" : "open",
                        tone: "success",
                      })),
                    }
                  : f
              ),
            }
      ),
    };
    await forget();
    await firstStart(later, { current: false });
    const about = key.about("quote");
    expect((await record()).given).toHaveProperty([about]);
    const r = await apply(later, { accepted: "update" });
    expect(lines(r)).toMatchObject({
      [about]: "unsure",
      [key.statePart("tone", "deal", "stage", "won")]: "unsure",
    });
    // No state had a category, and a path needs them: they arrive unasked.
    const won = (await stage()).enumOptions.find((o) => o.key === "won");
    expect(won).toMatchObject({ category: "done" });
    expect(won).not.toHaveProperty("tone");
    // Nobody removed anything, and no line may say so.
    expect(Object.values(lines(r))).not.toContain("removed");
    const [quote] = await q<{ d: string | null }>(
      `select ui_hints->>'description' as d from profiles where slug = 'quote'`
    );
    expect(quote!.d).toBeNull();
  });

  it("a first install names nothing it could not make as removed: it arrives with its type", async () => {
    const ghost = { slug: "ghost", displayName: "Ghost", properties: [] };
    const board = { name: "Ghosts", type: "table", scopeProfileSlug: "ghost" };
    const without = { ...VERSION_1, views: [...VERSION_1.views, board] };
    await forget();
    const dry = await apply(without, { accepted: "install", dryRun: true });
    expect(dry.items.passedOver).toEqual([]);
    await apply(without, { accepted: "install" });
    expect((await record()).unsure).toEqual([]);

    const r = await apply(
      { ...without, profiles: [...VERSION_1.profiles, ghost] },
      { accepted: "update" }
    );
    expect(r.views.added).toEqual(["Ghosts"]);
  });

  it("what a former start put back counts as given", async () => {
    await edit();
    await forget();
    // The former software's start: every missing part of the template returns.
    await apply(VERSION_1, { accepted: "install" });
    await forget();
    await firstStart();
    const r = await apply(VERSION_2, { accepted: "update", dryRun: true });
    expect(Object.values(lines(r))).not.toContain("removed");
    expect(Object.values(lines(r))).not.toContain("unsure");
  });

  it("with nothing proven, everything is asked, as before", async () => {
    await edit();
    await forget();
    await apply(VERSION_1);
    const r = await apply(VERSION_2, { accepted: "update", dryRun: true });
    expect(lines(r)).toMatchObject({
      [key.field("deal", "note")]: "unsure",
      [key.view("Notes")]: "unsure",
      "label:deal.stage.won": "maybe-edited",
    });
  });

  it.each([
    ["no record", undefined],
    // It kept views, and passed over this one without a word.
    [
      "a partial record",
      { given: { "kind:deal": "", "view:Deals": "" }, unsure: ["kind:recipe"] },
    ],
  ])(
    "a type of another space, and the view on it, stay asked about: %s",
    async (_, partial) => {
      const here = WS;
      WS = globalThis.crypto.randomUUID();
      await q(
        `insert into workspaces (id, name, owner_id, settings) values ($1,'Kitchen',$2,'{}'::jsonb)`,
        [WS, USER]
      );
      const recipe = {
        slug: "recipe",
        displayName: "Recipe",
        scope: "shared",
        properties: [{ slug: "course", label: "Course", valueType: "string" }],
      };
      await apply(
        { profiles: [recipe] },
        { accepted: "install", installedByPackage: "kitchen" }
      );
      WS = here;
      const both = {
        ...VERSION_1,
        profiles: [...VERSION_1.profiles, recipe],
        views: [
          ...VERSION_1.views,
          { name: "Recipes", type: "table", scopeProfileSlug: "recipe" },
        ],
      } as never;
      await forget();
      if (partial)
        await q(
          `update workspaces set settings = settings || jsonb_build_object('templateGiven', jsonb_build_object($2::text, $3::jsonb)) where id = $1`,
          [WS, SLUG, JSON.stringify(partial)]
        );
      await firstStart(both, { definition: both });
      const { given, unsure } = await record();
      expect(unsure).toEqual([
        key.field("recipe", "course"),
        key.kind("recipe"),
        key.view("Recipes"),
      ]);
      expect(given).not.toHaveProperty([key.view("Recipes")]);
      expect(given).not.toHaveProperty([key.kind("recipe")]);
      // The start gave nobody the use of it.
      expect(
        await q(
          `select 1 from space_access a join profiles p on p.id = a.object_id where p.slug = 'recipe' and a.workspace_id = $1`,
          [WS]
        )
      ).toEqual([]);
    }
  );

  it("a name nobody changed is known as the template's, so its new name comes ticked; a person's own stays", async () => {
    const renamed = {
      ...VERSION_1,
      views: [
        { ...VERSION_1.views[0]!, name: "All deals", formerNames: ["Deals"] },
        { ...VERSION_1.views[1]!, name: "Memos", formerNames: ["Notes"] },
      ],
    };
    const offered = async () =>
      (
        await readTemplateNames(h.db, {
          workspaceId: WS,
          packageSlug: SLUG,
          template: renamed,
        })
      ).changes.map((c) => [c.from, c.suggested]);
    // As the former software left them: made by the template, no name stamp.
    await q(`update views set metadata = metadata - $1::text`, [
      VIEW_NAME_STAMP_KEY,
    ]);
    await q(`update views set name = 'My notes' where name = 'Notes'`);
    await forget();
    expect(await offered()).toEqual([["Deals", false]]);
    await firstStart();
    expect(await offered()).toEqual([
      ["Deals", true],
      // Theirs: its new name in the template is never proposed ticked.
      ["My notes", false],
    ]);
  });

  it.each([
    ["the version is known", true],
    ["no version is known", false],
  ])(
    "a board they renamed is known under its new name, and never made again: %s",
    async (_, known) => {
      // As the former software left them: no mark, and "Notes" made again by
      // a start after a first rename, then renamed too.
      const strip = () =>
        q(`update views set metadata = metadata - $1::text`, [
          VIEW_NAME_STAMP_KEY,
        ]);
      await q(`update views set name = 'First name' where name = 'Notes'`);
      await strip();
      await forget();
      await apply(VERSION_1, { accepted: "install" });
      await q(`update views set name = 'My notes' where name = 'Notes'`);
      // Of another sort: no trace of the template's.
      await q(`update views set name = 'My deals' where name = 'Deals'`);
      await q(`update views set type = 'list' where name = 'My deals'`);
      await strip();
      await forget();
      const count = async () =>
        (await q(`select 1 from views where type = 'whiteboard'`)).length;
      const before = await count();
      await (known ? firstStart() : apply(VERSION_1));

      const r = await apply(VERSION_1, { accepted: "update", dryRun: true });
      expect(lines(r)).toEqual({ [key.view("Deals")]: "unsure" });
      await apply(VERSION_1, { accepted: "update" });
      expect(await count()).toBe(before);
      expect(
        await q(`select name from views where name = 'My notes'`)
      ).toHaveLength(1);
    }
  );

  it("one start is enough, and says what it recorded; the next one records nothing", async () => {
    await edit();
    await forget();
    const first = await firstStart();
    expect(first.recorded).toEqual({
      given: Object.keys((await record()).given).length,
      edited: 1, // a renamed state
      removed: 1, // a board
      unsure: 3, // a field, a state, a menu item
    });
    expect((await firstStart()).recorded).toBeUndefined();
  });

  it("a start that stops half way is done again in full by the next one", async () => {
    await edit();
    await q(`update views set metadata = metadata - $1::text`, [
      VIEW_NAME_STAMP_KEY,
    ]);
    await forget();
    const breakOn = (table: string) =>
      h.client!.exec(`
        create or replace function stop_here() returns trigger as $$ begin raise exception 'stopped'; end $$ language plpgsql;
        create trigger stop_here before update on ${table} for each row execute function stop_here();`);
    const mend = (table: string) =>
      h.client!.exec(`drop trigger stop_here on ${table}`);
    for (const table of ["views", "workspaces"]) {
      await breakOn(table);
      await expect(firstStart()).rejects.toThrow();
      await mend(table);
      expect(await record()).toBeNull();
    }
    expect((await firstStart()).recorded).toMatchObject({
      edited: 1,
      removed: 1,
    });
    const stamps = await q<{ s: string | null }>(
      `select metadata->>$1 as s from views where name = 'Deals'`,
      [VIEW_NAME_STAMP_KEY]
    );
    expect(stamps).toEqual([{ s: "Deals" }]);
  });

  it("changes nothing a person can see, and tells nobody", async () => {
    await edit();
    await q(`update views set metadata = metadata - $1::text`, [
      VIEW_NAME_STAMP_KEY,
    ]);
    // Types made before the name marks.
    await q(`update profiles set ui_hints = ui_hints - $1::text`, [
      KIND_NAME_STAMP_KEY,
    ]);
    await forget();
    /** Every row, without the marks this start is there to write. */
    const everything = async () => {
      const out: Record<string, unknown[]> = {};
      for (const value of Object.values(schema)) {
        if (!(value instanceof PgTable)) continue;
        const { name } = getTableConfig(value);
        const rows = await q<any>(`select * from "${name}"`).catch(() => []);
        if (rows.length === 0) continue;
        out[name] = rows
          .map((row) => {
            const r = structuredClone(row);
            delete r.settings?.templateGiven;
            // The template's state, rewritten in its one shape.
            delete r.settings?.template;
            delete r.metadata?.[VIEW_NAME_STAMP_KEY];
            delete r.ui_hints?.[KIND_NAME_STAMP_KEY];
            return JSON.stringify(r);
          })
          .sort();
      }
      return out;
    };
    const before = await everything();
    expect((await firstStart()).recorded).toBeDefined();
    expect(await everything()).toEqual(before);
  });

  it("a dry run writes no record", async () => {
    await forget();
    await apply(VERSION_1, {
      dryRun: true,
      installed: {
        definition: VERSION_1 as never,
        automations: { here: [], missing: [] },
        current: true,
      },
    });
    expect(await record()).toBeNull();
  });

  describe("a pod that ran the first software that kept a record", () => {
    const FULL = {
      ...VERSION_1,
      profiles: [
        {
          ...DEAL,
          uiHints: { presentation: { shape: "card" } },
          properties: DEAL.properties.map((p: any) =>
            p.slug === "amount" ? { ...p, role: "amount" } : p
          ),
        },
        QUOTE,
      ],
      bentoLayout: [
        ...VERSION_1.bentoLayout,
        {
          widgetType: "text",
          pos: { x: 4, y: 0, w: 2, h: 2 },
          // Several settings: that software kept them in this very order.
          config: { title: "Hello", big: true },
        },
      ],
      relationDefs: [{ slug: "follows", displayName: "Follows" }],
      entityLinks: [
        {
          sourceProfileSlug: "deal",
          targetProfileSlug: "quote",
          type: "follows",
          required: true,
        },
      ],
    };
    const HELLO = 'text:{"title":"Hello","big":true}';
    /**
     * Its record of FULL after `edit()`, as its own code wrote it (backend
     * a447f2eb9a, run on this very test), but for the tile `HELLO`.
     */
    const ITS_RECORD: TemplateGiven = {
      given: {
        "kind:deal": "",
        "kind:quote": "",
        "view:Deals": "",
        "field:deal.stage": "",
        "field:deal.amount": "",
        "menu:profile:deal": "",
        "state:deal.stage.won": "",
        "home:39696281b0c8d415": "",
        "home:d24bb336fe962d96": "",
        "state:deal.stage.open": "Open",
        [key.home(HELLO)]: "",
      },
      unsure: [
        "field:deal.note",
        "menu:profile:quote",
        "state:deal.stage.lost",
        "view:Notes",
      ],
    };
    const store = (record: TemplateGiven) =>
      q(
        `update workspaces set settings = jsonb_set(settings, '{templateGiven}', jsonb_build_object($2::text, $3::jsonb)) where id = $1`,
        [WS, SLUG, JSON.stringify(record)]
      );
    const start = () => firstStart(FULL, { definition: FULL as never });

    it("its record is completed once, and no key it has is touched", async () => {
      await apply(FULL, { accepted: "install" });
      await edit();
      // They also cleared single values, a link, and a tile it had listed.
      await q(
        `update profiles set ui_hints = ui_hints - 'description' - 'presentation' where slug = 'deal'`
      );
      await q(`update profile_properties set semantic_role = null`);
      await q(`delete from profile_relations`);
      await q(
        `update views set config = jsonb_set(config, '{blocks}', (select jsonb_agg(b) from jsonb_array_elements(config->'blocks') b where b::text not like '%Hello%')) where type = 'bento'`
      );
      await store(ITS_RECORD);

      expect((await start()).recorded).toBeDefined();
      const { given, unsure, knows } = await record();
      const { [key.home(HELLO)]: hello, ...its } = ITS_RECORD.given;
      expect(given).toMatchObject(its);
      // The same tile, under the key of today.
      const tile = key.home('text:{"big":true,"title":"Hello"}');
      expect(given[tile]).toBe(hello);
      expect(given).not.toHaveProperty([key.home(HELLO)]);
      expect(unsure).toEqual(expect.arrayContaining(ITS_RECORD.unsure));
      expect(knows).toEqual(TEMPLATE_RECORD_KINDS);
      // By the same readings: rewritten at every start = cleared, else asked.
      expect(given[key.look("deal")]).toBeTruthy();
      expect(given).toMatchObject({
        [key.about("deal")]: "",
        [key.role("deal", "amount")]: "",
      });
      expect(unsure).toContain(key.link("deal->quote:follows"));

      // Once: what is cleared from here on is known from the record.
      expect((await start()).recorded).toBeUndefined();

      const next = {
        ...FULL,
        views: [...FULL.views, { name: "Won deals", type: "whiteboard" }],
      };
      const r = await apply(next, { accepted: "update" });
      expect(lines(r)).toMatchObject({
        [tile]: "removed",
        [key.about("deal")]: "unsure",
        [key.role("deal", "amount")]: "unsure",
        [key.link("deal->quote:follows")]: "unsure",
      });
      expect(r.views.added).toEqual(["Won deals"]);
      expect(await q(`select 1 from profile_relations`)).toEqual([]);
      const [deal] = await q<{ h: Record<string, unknown> }>(
        `select ui_hints as h from profiles where slug = 'deal'`
      );
      expect(deal!.h).not.toHaveProperty("presentation");
      expect(deal!.h).not.toHaveProperty("description");
    });

    it("the catalog did not answer: its record stays as it is for the next start", async () => {
      await apply(FULL, { accepted: "install" });
      await store(ITS_RECORD);
      await apply(FULL, { recordLater: true });
      expect(await record()).toEqual(ITS_RECORD);
    });
  });
});
