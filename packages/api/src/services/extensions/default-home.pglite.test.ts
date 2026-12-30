/**
 * `workspaces.defaultHome` through the REAL procedure and the REAL template
 * resolver, on PGlite with every table. Catalog rows are shaped like the real
 * ones: `_meta` holds only the slug, an extension's `workspaceName` is its
 * BASE's name, and its own name is on the row.
 *
 * The space: template `ops`; extensions `venues` and `grants` on, `events` off.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

vi.setConfig({ testTimeout: 60_000 });

const h = vi.hoisted(() => {
  const state = {
    /** Statements sent since a test last cleared it. */
    sent: [] as string[],
    /** A statement matching this fails, as a pod that lost the read. */
    fail: null as RegExp | null,
    client: null as null | {
      exec: (sql: string) => Promise<unknown>;
      query: <T>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>;
    },
    db: null as unknown,
    async init(): Promise<unknown> {
      if (!state.db) {
        const { PGlite } = await import("@electric-sql/pglite");
        const { drizzle } = await import("drizzle-orm/pglite");
        const schema = await import("@synap/database/schema");
        const client = new PGlite();
        state.client = client as unknown as typeof state.client;
        const query = client.query.bind(client);
        (client as unknown as { query: typeof query }).query = ((
          ...args: Parameters<typeof query>
        ) => {
          state.sent.push(args[0]);
          if (state.fail?.test(args[0]))
            return Promise.reject(new Error("the read was lost"));
          return query(...args);
        }) as typeof query;
        state.db = drizzle(client, { schema });
      }
      return state.db;
    },
    async clientPgModule() {
      const db = await state.init();
      return {
        db,
        sql: undefined,
        getDb: async () => db,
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
vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const db = await h.init();
  return { ...actual, db, getDb: async () => db };
});

import { officialCatalogUrl } from "@synap/jobs/workers/cp-catalog-sync.js";
import { workspacesRouter } from "../../routers/workspaces.js";
import { pgliteAllTablesDdl } from "../../__tests__/pglite-ddl.js";

const q = async <T = Record<string, unknown>>(sql: string, p?: unknown[]) =>
  (await h.client!.query<T>(sql, p)).rows;

const OWNER = randomUUID();
const VIEWER = randomUUID();
const STRANGER = randomUUID();
const WS = randomUUID();
const id = Object.fromEntries(
  [
    "supplier",
    "grant",
    "backer",
    "event",
    "venue",
    "booking",
    "person",
    "deadline",
    "stage",
    "hidden",
    "soon",
    "later",
    "undated",
    "done",
    "ada",
    "acme",
  ].map((k) => [k, randomUUID()])
) as Record<string, string>;

const inDays = (n: number) => {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString();
};

async function catalog(
  slug: string,
  name: string,
  definition: Record<string, unknown> | null,
  extra: { tags?: string[]; retired?: boolean; source?: string } = {}
) {
  await q(
    `insert into cp_catalog_cache (source, kind, slug, name, description, version, tags, definition, retired_at)
     values ($1,'template',$2,$3,$4,'1',$5,$6::jsonb,$7)`,
    [
      extra.source ?? officialCatalogUrl(),
      slug,
      name,
      `${name} description`,
      extra.tags ?? [],
      definition &&
        JSON.stringify({
          _meta: { slug },
          workspaceName: "Operations",
          profiles: [],
          views: [],
          ...definition,
        }),
      extra.retired ? inDays(-1) : null,
    ]
  );
}
const profilesOf = (...slugs: string[]) => ({
  profiles: slugs.map((slug) => ({ slug })),
});

const GRANT_STEP = {
  profile: "grant",
  title: "Track a grant",
  body: "Start with one you are writing.",
  button: "Add a grant",
};

const pack = (slug: string, day: number) => ({
  slug,
  version: "1",
  installedAt: `2026-01-0${day}T00:00:00.000Z`,
});

async function setPacks(packs: unknown[]) {
  await q(`update workspaces set settings = $2::jsonb where id = $1`, [
    WS,
    JSON.stringify({
      template: { slug: "ops", version: "1", state: "active", packs },
    }),
  ]);
}
const PACKS = [
  pack("venues", 1),
  {
    ...pack("events", 2),
    off: {
      at: "2026-01-05T00:00:00.000Z",
      by: OWNER,
      hidden: { kinds: ["event"], views: [] },
      paused: { playbooks: [], automations: [] },
      removed: { homeBlocks: [], sidebarItems: [], actionButtons: [] },
    },
  },
  pack("grants", 3),
];

async function seed() {
  for (const t of [
    "workspaces",
    "workspace_members",
    "profiles",
    "property_defs",
    "profile_properties",
    "entities",
    "entity_facets",
    "entity_property_index",
    "cp_catalog_cache",
  ])
    await q(`delete from ${t}`);
  await q(
    `insert into workspaces (id, name, owner_id, package_slug) values ($1,'Operations',$2,'ops')`,
    [WS, OWNER]
  );
  await setPacks(PACKS);
  await q(
    `insert into workspace_members (id, workspace_id, user_id, role) values
       (gen_random_uuid(),$1,$2,'owner'), (gen_random_uuid(),$1,$3,'viewer')`,
    [WS, OWNER, VIEWER]
  );
  for (const [slug, name, kind, hints] of [
    ["supplier", "Supplier", "kind", {}],
    ["grant", "Grant", "kind", { icon: "coins", color: "#0a7" }],
    ["backer", "Backer", "role", {}],
    ["event", "Event", "kind", {}],
    ["venue", "Venue", "kind", {}],
    ["booking", "Enquiry", "kind", { description: "A date being asked for." }],
  ] as const)
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, ui_hints, scope, workspace_id, is_active)
       values ($1,$2,$3,$4,$5::jsonb,'workspace',$6,true)`,
      [id[slug], slug, name, kind, JSON.stringify(hints), WS]
    );
  await q(`update profiles set plural = 'funding calls' where id = $1`, [
    id.grant,
  ]);
  await q(
    `insert into profiles (id, slug, display_name, scope, entity_scope, is_active) values ($1,'person','Person','system','pod',true)`,
    [id.person]
  );
  for (const [key, slug, type] of [
    ["deadline", "deadline", "date"],
    ["stage", "stage", "string"],
  ])
    await q(
      `insert into property_defs (id, slug, value_type) values ($1,$2,$3)`,
      [id[key!], slug, type]
    );
  await q(
    `insert into profile_properties (profile_id, property_def_id, temporal_role, is_lifecycle) values ($1,$2,'due',false), ($3,$4,null,true)`,
    [id.grant, id.deadline, id.booking, id.stage]
  );

  const record = (
    key: string,
    title: string,
    kind: string,
    o: {
      home?: string | null;
      podWide?: boolean;
      category?: string;
      updated?: number;
    } = {}
  ) =>
    q(
      `insert into entities (id, user_id, workspace_id, home_workspace_id, profile_id, type, title, status, status_category, updated_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)`,
      [
        id[key],
        OWNER,
        o.podWide ? null : WS,
        o.home ?? null,
        id[kind],
        kind,
        title,
        o.category ?? null,
        inDays(o.updated ?? -10),
      ]
    );
  // A shared row filed here: the space's members read it, no one else does.
  await record("hidden", "Secret grant", "grant", { podWide: true, home: WS });
  await record("soon", "Due soon", "grant", { updated: -9 });
  await record("later", "Due later", "grant", { updated: -1 });
  await record("undated", "No date", "grant", { updated: 0 });
  await record("done", "Already won", "grant", {
    category: "done",
    updated: 0,
  });
  await record("acme", "Acme", "supplier");
  await record("ada", "Ada", "person", { podWide: true });
  await q(
    `insert into entity_facets (id, entity_id, profile_id, user_id, workspace_id) values (gen_random_uuid(),$1,$2,$3,$4)`,
    [id.ada, id.backer, OWNER, WS]
  );
  for (const [key, days] of [
    ["hidden", 1],
    ["soon", 2],
    ["later", 30],
    ["done", 1],
  ] as const)
    await q(
      `insert into entity_property_index (entity_id, property_def_id, value_ts) values ($1,$2,$3)`,
      [id[key], id.deadline, inDays(days)]
    );

  await catalog("ops", "Operations", {
    ...profilesOf("supplier"),
    onboarding: {
      firstStep: {
        profile: "supplier",
        title: "Name a supplier",
        body: "One you pay.",
        button: "Add one",
      },
    },
  });
  await catalog(
    "grants",
    "Grant Funding",
    {
      ...profilesOf("grant", "backer"),
      intent: { firstStep: GRANT_STEP },
    },
    { tags: ["extends:ops"] }
  );
  await catalog("events", "Event Planning", profilesOf("event"), {
    tags: ["extends:ops"],
  });
  await catalog("venues", "Venue Booking", profilesOf("venue", "booking"));
  // Offered: by its tag (no cached body) and by its compose dependency.
  await catalog("festivals", "Festivals", null, { tags: ["extends:ops"] });
  await catalog("tours", "Tours", {
    dependencies: [{ slug: "ops", relation: "compose" }],
  });
  // Not offered.
  await catalog("needs-ops", "Needs Ops", {
    dependencies: [{ slug: "ops", relation: "require" }],
  });
  await catalog("unrelated", "Unrelated", null, { tags: ["extends:crm"] });
  await catalog("old", "Old", null, { tags: ["extends:ops"], retired: true });
  await catalog("theirs", "Theirs", null, {
    tags: ["extends:ops"],
    source: "acme",
  });
}

/** The template's declared first step, moved to another type. */
const catalogStep = (slug: string, profile: string) =>
  q(
    `update cp_catalog_cache set definition = jsonb_set(definition, '{onboarding,firstStep,profile}', to_jsonb($2::text)) where slug = $1`,
    [slug, profile]
  );

const read = (userId: string) =>
  workspacesRouter
    .createCaller({
      db: h.db,
      authenticated: true,
      userId,
      workspaceId: WS,
    } as never)
    .defaultHome({ workspaceId: WS });

beforeAll(async () => {
  await h.init();
  await h.client!.exec(pgliteAllTablesDdl());
  await q(
    `insert into users (id, email, name, user_type) values
       ($1,'o@x.test','Owner','human'), ($2,'v@x.test','Viewer','human'), ($3,'s@x.test','Stranger','human')`,
    [OWNER, VIEWER, STRANGER]
  );
  // A pod user who is a member of no space (`podReaderWhere`).
  await q(
    `insert into pod_members (id, user_id, pod_role) values (gen_random_uuid(), $1, 'member')`,
    [STRANGER]
  );
}, 120_000);

beforeEach(async () => {
  h.fail = null;
  await seed();
});

describe("workspaces.defaultHome", () => {
  it("lists extensions newest first under their own names; an off one is empty", async () => {
    const { extensions } = await read(OWNER);
    expect(extensions.map((e) => [e.slug, e.name, e.state])).toEqual([
      ["grants", "Grant Funding", "on"],
      ["events", "Event Planning", "off"],
      ["venues", "Venue Booking", "on"],
    ]);
    expect(extensions[1]).toMatchObject({
      installedAt: "2026-01-02T00:00:00.000Z",
      firstStep: null,
      types: [],
      recent: [],
    });
  });

  it("gives the DECLARED first step, counts, and recent open records by next date", async () => {
    const [grants] = (await read(OWNER)).extensions;
    expect(grants!.firstStep).toEqual({
      type: "grant",
      typeName: "Grant",
      title: GRANT_STEP.title,
      body: GRANT_STEP.body,
      button: GRANT_STEP.button,
    });
    expect(grants!.types).toEqual([
      {
        slug: "grant",
        name: "Grant",
        // Its stored plural, else one made by the pod's own rule.
        plural: "Funding calls",
        icon: "coins",
        color: "#0a7",
        role: false,
        count: 5,
      },
      // A role counts the records wearing it here.
      {
        slug: "backer",
        name: "Backer",
        plural: "Backers",
        icon: null,
        color: null,
        role: true,
        count: 1,
      },
    ]);
    expect(grants!.recent.map((r) => r.title)).toEqual([
      "Secret grant",
      "Due soon",
      "Due later",
    ]);
    expect(grants!.recent[1]).toEqual({
      id: id.soon,
      title: "Due soon",
      type: "grant",
      status: null,
      date: inDays(2),
    });
  });

  it("cuts today at the reader's midnight, not UTC's", async () => {
    const zone = (tz: string) =>
      q(`update users set timezone = $2 where id = $1`, [OWNER, tz]);
    await zone("America/Los_Angeles");
    await q(`delete from entity_property_index`);
    for (const [key, at, day] of [
      // All-day: the reader's today, UTC's yesterday.
      ["soon", "2026-03-09T00:00:00.000Z", "2026-03-09"],
      // 02:00 on the reader's today.
      ["later", "2026-03-09T09:00:00.000Z", null],
      // 22:00 on the reader's yesterday.
      ["undated", "2026-03-09T05:00:00.000Z", null],
    ] as const)
      await q(
        `insert into entity_property_index (entity_id, property_def_id, value_ts, value_day) values ($1,$2,$3,$4)`,
        [id[key], id.deadline, at, day]
      );
    // 19:00 on 9 March in Los Angeles, already 10 March in UTC.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-10T03:00:00.000Z"));
    try {
      const [grants] = (await read(OWNER)).extensions;
      expect(grants!.recent.map((r) => [r.title, r.date])).toEqual([
        ["Due soon", "2026-03-09"],
        ["Due later", "2026-03-09T09:00:00.000Z"],
        ["No date", "2026-03-09T05:00:00.000Z"],
      ]);
    } finally {
      vi.useRealTimers();
      await zone("UTC");
    }
  });

  it("DERIVES a first step from the first type with a lifecycle", async () => {
    const venues = (await read(OWNER)).extensions[2]!;
    expect(venues.types.map((t) => t.slug)).toEqual(["venue", "booking"]);
    expect(venues.firstStep).toEqual({
      type: "booking",
      typeName: "Enquiry",
      title: "Add your first enquiry",
      body: "A date being asked for.",
      button: "Add an enquiry",
    });
  });

  it("keeps the space's own types apart from the extensions'", async () => {
    const { own } = await read(OWNER);
    expect(own.types).toEqual([
      {
        slug: "supplier",
        name: "Supplier",
        plural: "Suppliers",
        icon: null,
        color: null,
        role: false,
        count: 1,
      },
    ]);
    expect(own.firstStep).toMatchObject({
      type: "supplier",
      title: "Name a supplier",
    });
    expect(own.recent.map((r) => [r.type, r.title])).toEqual([
      ["supplier", "Acme"],
    ]);
  });

  it("lists the most used own type's records when the first step's has none", async () => {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, ui_hints, scope, workspace_id, is_active)
       values ($1,'depot','Depot','kind','{}'::jsonb,'workspace',$2,true)`,
      [randomUUID(), WS]
    );
    await catalogStep("ops", "depot");
    const { own } = await read(OWNER);
    expect(own.firstStep?.type).toBe("depot");
    expect(own.recent.map((r) => r.title)).toEqual(["Acme"]);
  });

  it("never DERIVES a first step from a role", async () => {
    await q(
      `update cp_catalog_cache set definition = definition || $1::jsonb where slug = 'grants'`,
      [JSON.stringify({ ...profilesOf("backer", "grant"), intent: null })]
    );
    const [grants] = (await read(OWNER)).extensions;
    expect(grants!.types.map((t) => t.slug)).toEqual(["backer", "grant"]);
    expect(grants!.firstStep?.type).toBe("grant");
  });

  it("never passes an off extension's types as own when its record is unreadable", async () => {
    await setPacks([
      pack("venues", 1),
      { ...pack("events", 2), off: { at: "2026-01-05T00:00:00.000Z" } },
      pack("grants", 3),
    ]);
    const { extensions, own } = await read(OWNER);
    expect(extensions[1]).toMatchObject({ state: "off", types: [] });
    expect(own.types.map((t) => t.slug)).toEqual(["supplier"]);
  });

  // A pod-visible space opens to a pod user who is not a member. A shared row
  // filed for it is read by its members only (`home-space-visibility.ts`).
  it("hides from a reader's counts and recents what they may not read", async () => {
    await q(
      `update workspaces set settings = settings || '{"workspaceVisibility":"pod_visible"}'::jsonb where id = $1`,
      [WS]
    );
    await q(
      `insert into pod_members (id, user_id, pod_role) values ($1, $2, 'member')`,
      [randomUUID(), STRANGER]
    );
    const [grants] = (await read(STRANGER)).extensions;
    expect(grants!.types.map((t) => [t.slug, t.count])).toEqual([
      ["grant", 4],
      // Worn by a shared person, through a facet of a space they are not in.
      ["backer", 0],
    ]);
    expect(grants!.recent.map((r) => r.title)).toEqual([
      "Due soon",
      "Due later",
      "No date",
    ]);
  });

  it("keeps an extension whose template cannot be read, and the others", async () => {
    await setPacks([...PACKS, pack("ghost", 4)]);
    const { extensions } = await read(OWNER);
    expect(extensions[0]).toMatchObject({
      slug: "ghost",
      name: "ghost",
      failed: true,
      types: [],
      firstStep: null,
    });
    expect(extensions[1]!.types.map((t) => t.slug)).toEqual([
      "grant",
      "backer",
    ]);
  });

  // Recents alone order by the last update.
  const RECENTS = /from "entities"[\s\S]*order by[\s\S]*"updated_at" desc/;
  // The live rows of the kinds a template declares, and no other profile read.
  const BROUGHT =
    /^select "id", "slug", "display_name", "scope", "workspace_id" from "profiles"/;

  it("unread recents are said to be, never a first step to take", async () => {
    h.fail = RECENTS;
    const { extensions, own } = await read(OWNER);
    expect(extensions[0]).toMatchObject({
      slug: "grants",
      failed: true,
      firstStep: null,
      recent: [],
    });
    // What was read stays: five grants.
    expect(extensions[0]!.types[0]).toMatchObject({ slug: "grant", count: 5 });
    expect(own).toMatchObject({ failed: true, firstStep: null, recent: [] });
    expect(own.types.map((t) => t.slug)).toEqual(["supplier"]);
    h.fail = null;
    const again = await read(OWNER);
    expect(again.extensions.map((e) => e.failed)).toEqual([
      false,
      false,
      false,
    ]);
    expect(again.own.failed).toBe(false);
  });

  it("unread kinds are never passed as the space's own", async () => {
    h.fail = BROUGHT;
    const { extensions, own } = await read(OWNER);
    expect(extensions.filter((e) => e.failed).map((e) => e.slug)).toEqual([
      "grants",
      "venues",
    ]);
    expect(own.types.map((t) => t.slug)).toEqual(["supplier"]);
    expect(own).toMatchObject({ incomplete: true, failed: false });
  });

  it("nor is a kind that may be an unreadable template's", async () => {
    await q(
      `insert into profiles (id, slug, display_name, profile_kind, ui_hints, scope, workspace_id, is_active)
       values ($1,'spectre','Spectre','kind','{}'::jsonb,'workspace',$2,true)`,
      [randomUUID(), WS]
    );
    const slugs = async () =>
      (await read(OWNER)).own.types.map((t) => t.slug).sort();
    // Every extension is read: nothing else brings it, so it is the space's.
    expect(await slugs()).toEqual(["spectre", "supplier"]);
    await setPacks([...PACKS, pack("ghost", 4)]);
    expect(await slugs()).toEqual(["supplier"]);
    expect((await read(OWNER)).own.incomplete).toBe(true);
  });

  it("a kind two extensions bring is each one's, never the space's", async () => {
    await q(
      `update cp_catalog_cache set definition = definition || $1::jsonb where slug = 'venues'`,
      [JSON.stringify(profilesOf("venue", "booking", "grant"))]
    );
    const { extensions, own } = await read(OWNER);
    for (const e of [extensions[0]!, extensions[2]!])
      expect(e.types.map((t) => t.slug)).toContain("grant");
    expect(own.types.map((t) => t.slug)).toEqual(["supplier"]);
    expect(own.incomplete).toBe(false);
  });

  it("reads no view, playbook or automation row, and the dated fields once", async () => {
    h.sent.length = 0;
    await read(OWNER);
    const count = (re: RegExp) => h.sent.filter((x) => re.test(x)).length;
    expect(count(BROUGHT)).toBe(2);
    expect(
      count(/"metadata"[\s\S]* from "(views|playbooks|automations)"/)
    ).toBe(0);
    expect(count(/pp\.temporal_role IS NOT NULL/)).toBe(1);
  });

  it("offers what extends this template, never one already there or retired", async () => {
    const { available } = await read(OWNER);
    expect(available).toEqual({
      status: "ok",
      items: [
        {
          slug: "festivals",
          name: "Festivals",
          description: "Festivals description",
        },
        { slug: "tours", name: "Tours", description: "Tours description" },
      ],
    });
  });

  it("says unavailable, never empty, when the catalog cannot be read", async () => {
    await q(`alter table cp_catalog_cache rename to cp_catalog_cache_away`);
    try {
      expect((await read(OWNER)).available).toEqual({ status: "unavailable" });
    } finally {
      await q(`alter table cp_catalog_cache_away rename to cp_catalog_cache`);
    }
  });

  it("refuses someone with no access to the space", async () => {
    await expect(read(STRANGER)).rejects.toThrow();
  });
});
